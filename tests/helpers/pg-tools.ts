import { spawn, spawnSync } from "node:child_process";
import { closeSync, constants, openSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";

// Runs the ops/backup scripts with Postgres 16 tools. The scripts refuse any
// other version, so this uses the machine's own tools when they are 16 (CI
// installs postgresql-client-16) and otherwise the postgres:16 image, joined to
// the local database container so that "localhost" means the same server.

const OPS = path.resolve(import.meta.dirname, "../../ops/backup");
const DB_CONTAINER = "f3-challenges-db";

export type Mode = "local" | "docker";

export function chooseMode(): Mode {
  const own = spawnSync("pg_restore", ["--version"], { encoding: "utf8" });
  if (own.status === 0 && own.stdout.includes(" 16.")) return "local";
  const docker = spawnSync("docker", ["inspect", "--format", "{{.State.Running}}", DB_CONTAINER], { encoding: "utf8" });
  if (docker.status === 0 && docker.stdout.trim() === "true") return "docker";
  throw new Error(
    "The backup tests need the Postgres 16 tools (postgresql-client-16) or Docker with the " +
      `${DB_CONTAINER} container running (npm run db:local:up). Neither was found, and this test is never skipped.`,
  );
}

export type RunOptions = {
  env?: Record<string, string>;
  /** A folder (inside the work folder) whose commands win over the real ones. */
  pathFirst?: string;
};
export type Outcome = { code: number | null; out: string };
/** "ok", or the output when the command failed, so a failing test shows why. */
export const passes = (o: Outcome) => (o.code === 0 ? "ok" : o.out);

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const clean = (s: string) => s.replace(/\r/g, "");

export class Tools {
  /** Where the scripts are, as the scripts' own process sees the path. */
  readonly ops: string;
  /** The work folder as seen by the scripts. `host` is the same folder on this machine. */
  readonly work: string;

  constructor(
    readonly mode: Mode,
    readonly host: string,
  ) {
    this.ops = mode === "local" ? OPS : "/ops";
    this.work = mode === "local" ? host : "/work";
  }

  /** A path under the work folder, as the scripts see it. */
  inside(...parts: string[]): string {
    return path.posix.join(this.work, ...parts);
  }

  /** A path under the work folder, as this machine sees it. */
  onHost(...parts: string[]): string {
    return path.join(this.host, ...parts);
  }

  private command(argv: string[], opts: RunOptions, tty: boolean): string[] {
    const wrapped = opts.pathFirst
      ? ["sh", "-c", 'PATH="$0:$PATH"; exec "$@"', opts.pathFirst, ...argv]
      : argv;
    if (this.mode === "local") {
      return ["env", ...Object.entries(opts.env ?? {}).map(([k, v]) => `${k}=${v}`), ...wrapped];
    }
    const user = typeof process.getuid === "function" && process.platform === "linux" ? ["--user", `${process.getuid()}:${process.getgid?.() ?? 0}`] : [];
    return [
      "docker", "run", "--rm", tty ? "-it" : "-i", ...user,
      "--network", `container:${DB_CONTAINER}`,
      ...Object.entries(opts.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      "-v", `${OPS}:/ops:ro`,
      "-v", `${this.host}:/work`,
      "postgres:16",
      ...wrapped,
    ];
  }

  /** Runs a command with no terminal, as a scheduled job would. */
  run(argv: string[], opts: RunOptions = {}): Promise<Outcome> {
    const [cmd, ...args] = this.command(argv, opts, false);
    return collect(spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] }), undefined);
  }

  /**
   * Runs a command on a terminal, as a person would. When the script prints
   * `prompt`, `atPrompt` runs and then `answer` is typed.
   */
  runOnTerminal(
    argv: string[],
    opts: RunOptions,
    prompt: string,
    answer: string,
    atPrompt?: () => Promise<void>,
  ): Promise<Outcome> {
    // The command prints its own exit code, and that line is what ends the run.
    const inner = ["sh", "-c", '"$@"; echo "exit-code:$?"', "sh", ...this.command(argv, opts, true)];
    // macOS uses BSD script. Linux uses Python's pty module, not util-linux
    // script: on Ubuntu 24.04 (CI), script never exits and can drop the end of
    // the output, exit-code line included, which hung a recover.sh test until
    // its timeout in about one CI run in five.
    const wrapped =
      process.platform === "darwin" ? ["script", "-q", "/dev/null", ...inner] : ["python3", "-c", PTY, ...inner];
    // script and Python want a real pipe or terminal on stdin. A Node pipe is a
    // socket, which BSD script refuses, so a named pipe feeds a shell
    // pipeline instead. It is held open here, so the shell never sees EOF
    // before the answer is typed.
    const fifo = path.join(this.host, `typed-${process.pid}-${Date.now()}`);
    const made = spawnSync("mkfifo", [fifo]);
    if (made.status !== 0) throw new Error("mkfifo failed, so no terminal can be set up");
    const fd = openSync(fifo, constants.O_RDWR);
    // Its own process group (bash, the terminal wrapper and the feeder), so
    // the end of the run can stop the wrapper. The command itself runs in the
    // terminal's own session and gets a hangup when the terminal closes.
    const child = spawn("bash", ["-c", `${wrapped.map(quote).join(" ")} < <(cat ${quote(fifo)} 2>/dev/null)`], {
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const type = (text: string) => {
      if (!closed) writeSync(fd, text);
    };
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      closeSync(fd);
      unlinkSync(fifo);
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // Already gone.
      }
    };
    return collect(child, { prompt, answer, atPrompt }, type, close).finally(close);
  }
}

type Typing = { prompt: string; answer: string; atPrompt?: () => Promise<void> };
const MARKER = /^exit-code:(\d+)\n/m;
/** Runs argv on a new terminal and exits with its exit code. */
const PTY = "import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))";
/** Well under the tests' 180 s, so a run that never ends fails with what it printed. */
const TERMINAL_DEADLINE_MS = 90_000;

function collect(
  child: ReturnType<typeof spawn>,
  typing: Typing | undefined,
  type?: (text: string) => void,
  endInput?: () => void,
): Promise<Outcome> {
  return new Promise((resolve, rejectOnce) => {
    let out = "";
    let typed = false;
    let done = false;
    const reject = (e: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      endInput?.();
      rejectOnce(e instanceof Error ? e : new Error(String(e)));
    };
    const deadline = typing
      ? setTimeout(() => {
          reject(new Error(`No exit-code line within ${TERMINAL_DEADLINE_MS / 1000} s. Output so far:\n${clean(out)}`));
        }, TERMINAL_DEADLINE_MS)
      : undefined;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      endInput?.(); // closes the input and stops what is left of the run
      resolve({ code, out: clean(out).replace(MARKER, "").trim() });
    };
    const take = (chunk: Buffer) => {
      out += chunk.toString();
      const text = clean(out);
      const marker = typing ? MARKER.exec(text) : null;
      if (marker) return finish(Number(marker[1]));
      if (typing && !typed && text.includes(typing.prompt)) {
        typed = true;
        void (async () => {
          await typing.atPrompt?.();
          type?.(`${typing.answer}\n`);
        })().catch(reject);
      }
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", reject);
    // The shell's feeder process can keep the output pipes open after the
    // command has finished, so "exit" plus a short wait is the end.
    child.on("close", finish);
    child.on("exit", (code) => setTimeout(() => finish(code), 300));
    if (!typing) child.stdin?.end();
  });
}
