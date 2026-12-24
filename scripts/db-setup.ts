/** Creates the tables and loads the dataset. The app also does this on first use. */
import { getDb } from "../src/lib/db";

const db = await getDb();
const [row] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
console.log(`Database ready with ${row?.n} dishes.`);
process.exit(0);
