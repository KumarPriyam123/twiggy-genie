import type { NextConfig } from "next";

const config: NextConfig = {
  // PGlite ships a WASM build of Postgres that must be loaded from node_modules, not bundled.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // These are read from disk at runtime, so the deployment has to carry them.
  outputFileTracingIncludes: { "/**": ["./db/schema.sql", "./data/restaurants.json", "./data/dishes.json"] },
};

export default config;
