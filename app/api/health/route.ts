import { checkHealth } from "@/app/lib/health";

// Read by health.yml and by anyone checking the site. Says nothing about PAX.
export const dynamic = "force-dynamic";

export async function GET() {
  const { ok, database, backupAgeHours } = await checkHealth();
  return Response.json(
    { ok, database, backupAgeHours },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
