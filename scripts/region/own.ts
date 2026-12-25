import { region } from "../../app/lib/region";

/**
 * Stops a script that would put the example region's names or F3 id into real
 * data. A plain checkout holds the example, so a script like that runs from a
 * worktree with the region's own files over it.
 */
export function ownRegion(what: string, isExample = region.example === true): void {
  if (!isExample) return;
  throw new Error(
    `${what} needs the region's own files, and this checkout holds the example (${region.region}). Pull them over a throwaway worktree first: docs/runbook.md, Scripts that need the region's files. Nothing was changed.`,
  );
}
