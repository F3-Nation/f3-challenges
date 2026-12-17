import { defineConfig } from "drizzle-kit";
import { databaseUrl } from "./db/url";

export default defineConfig({
  schema: "./db/schema.ts",
  out: "./db/migrations",
  dialect: "postgresql",
  casing: "snake_case",
  // Migrations need a direct connection. Neon's pooled URL is for the app.
  dbCredentials: { url: process.env.DATABASE_URL_UNPOOLED ?? databaseUrl() },
  strict: true,
});
