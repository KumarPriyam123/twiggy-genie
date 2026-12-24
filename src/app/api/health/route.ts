import { providers } from "@/lib/agent/llm";
import { getDb } from "@/lib/db";
import { route } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const db = await getDb();
  const [counts] = await db.query<{ restaurants: number; dishes: number }>(
    "SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes",
  );
  return { ok: true, ...counts, database: process.env.DATABASE_URL ? "postgres" : "embedded", models: providers().map((p) => p.model) };
});
