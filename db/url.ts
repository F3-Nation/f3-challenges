// Matches docker-compose.yml, so local work needs no settings file.
const LOCAL = "postgresql://postgres:postgres@localhost:5432/f3_challenges";

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url) return url;
  if (process.env.NODE_ENV === "production")
    throw new Error("DATABASE_URL is not set");
  return LOCAL;
}
