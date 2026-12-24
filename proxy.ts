import { NextResponse, type NextRequest } from "next/server";
import { choose, FLAG_COOKIE } from "@/app/lib/flag-rules";

/**
 * `?flag=new-board` on any page turns that flag on for this device, then opens
 * the same page without it. `?flag=-new-board` turns it off, `?flag=none`
 * forgets every choice. Runs only when an address has `flag` in it.
 */
export function proxy(req: NextRequest) {
  if (req.method !== "GET") return NextResponse.next();
  const url = req.nextUrl.clone();
  const value = choose(req.cookies.get(FLAG_COOKIE)?.value, url.searchParams.getAll("flag"));
  url.searchParams.delete("flag");
  // One leading slash only: `//host` would leave this site. Next.js sends an
  // address on its own host as a path, so the Lambda's host never shows.
  url.pathname = url.pathname.replace(/^[/\\]+/, "/");
  const res = NextResponse.redirect(url, { status: 307, headers: { "Cache-Control": "no-store" } });
  res.cookies.set(FLAG_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: value ? 30 * 86_400 : 0,
  });
  return res;
}

export const config = {
  matcher: [{ source: "/((?!api/|_next/).*)", has: [{ type: "query", key: "flag" }] }],
};
