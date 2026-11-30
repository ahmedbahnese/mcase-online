import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for mcase-online");

export const pool = new Pool({
  connectionString: databaseUrl,
  max: Number(process.env.DB_POOL_MAX ?? 5),
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
  // HOTFIX 2026-11-30: Supavisor (Supabase pooler, *.pooler.supabase.com)
  // presents a self-signed certificate chain that Node's default CA store
  // does not trust in the Vercel runtime, so strict verification breaks
  // every DB connection (SELF_SIGNED_CERT_IN_CHAIN) and, because
  // api/index.ts awaits initDatabase() with no error handling, every API
  // invocation 500s. This restores the pre-f2d4e19 behaviour that worked
  // live for weeks. Residual risk: a MITM presenting any certificate for
  // the pooler host would be accepted — the known, pre-existing Supavisor
  // limitation; strict verification is not possible without pinning
  // Supavisor's CA. This is NOT claimed to be fully secure.
  ssl: databaseUrl.includes("supabase.co") ? { rejectUnauthorized: false } : undefined,
});

export const db = drizzle(pool, { schema });
export * from "./schema";
