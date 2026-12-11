import app from "../artifacts/api-server/src/app";
import { initDatabase } from "../artifacts/api-server/src/lib/db-init";

// DB init (seeding) is best-effort: a transient pooler failure must not
// crash every invocation. On failure, reset so the next request retries.
let ready: Promise<void> | null = null;
function ensureReady(): Promise<void> {
  if (!ready) {
    ready = initDatabase().catch((err) => {
      console.error("initDatabase failed; will retry on next request", err);
      ready = null;
    });
  }
  return ready;
}

export default async function handler(req: any, res: any) {
  await ensureReady();
  return app(req, res);
}
