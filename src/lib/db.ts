import { readFile } from "node:fs/promises";
import path from "node:path";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Database extends Queryable {
  transaction<T>(run: (tx: Queryable) => Promise<T>): Promise<T>;
}

async function openPostgres(url: string): Promise<Database> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 5 });
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    async transaction(run) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await run({ query: async (sql, params) => (await client.query(sql, params)).rows });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

/** Real Postgres compiled to WASM, for tests and for running locally with no database to install. */
async function openEmbedded(dataDir?: string): Promise<Database> {
  const { PGlite } = await import("@electric-sql/pglite");
  if (dataDir) await (await import("node:fs/promises")).mkdir(dataDir, { recursive: true });
  const lite = new PGlite(dataDir);
  return {
    query: async <T>(sql: string, params?: unknown[]) => (await lite.query<T>(sql, params)).rows,
    transaction: (run) =>
      lite.transaction((tx) =>
        run({ query: async <T>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params)).rows }),
      ),
  };
}

const read = (file: string) => readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), file), "utf8");

/** Creates the tables and loads the dataset. Does nothing if the dishes are already there. */
export async function setupDatabase(db: Database): Promise<void> {
  const [table] = await db.query<{ exists: boolean }>("SELECT to_regclass('conversations') IS NOT NULL AS exists");
  if (table?.exists) {
    const [loaded] = await db.query<{ yes: boolean }>("SELECT EXISTS (SELECT 1 FROM dishes) AS yes");
    if (loaded?.yes) return;
  }

  await db.transaction(async (tx) => {
    // Several serverless instances can start at once. The lock lets one do the work while the rest wait.
    await tx.query("SELECT pg_advisory_xact_lock(727274)");
    for (const statement of (await read("db/schema.sql")).split(/;\s*$/m)) {
      if (statement.trim()) await tx.query(statement);
    }
    // jsonb_populate_recordset maps the dataset's keys onto columns of the same name.
    for (const name of ["restaurants", "dishes"]) {
      await tx.query(
        `INSERT INTO ${name} SELECT * FROM jsonb_populate_recordset(NULL::${name}, $1::jsonb) ON CONFLICT DO NOTHING`,
        [await read(`data/${name}.json`)],
      );
    }
  });
}

async function connect(): Promise<Database> {
  const url = process.env.DATABASE_URL;
  if (!url && process.env.VERCEL) throw new Error("DATABASE_URL is not set. Serverless hosting needs a real Postgres.");
  const db = url
    ? await openPostgres(url)
    : await openEmbedded(process.env.NODE_ENV === "test" ? undefined : path.join(/*turbopackIgnore: true*/ process.cwd(), ".data/pg"));
  await setupDatabase(db);
  return db;
}

// Kept on globalThis so Next.js hot reload does not open a second connection.
const shared = globalThis as typeof globalThis & { twiggyDb?: Promise<Database> };

export function getDb(): Promise<Database> {
  shared.twiggyDb ??= connect().catch((error) => {
    shared.twiggyDb = undefined; // let the next request try again
    throw error;
  });
  return shared.twiggyDb;
}
