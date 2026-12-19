import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

// No built-in fallback with a password any more (it shipped a real
// credential in the source). Without DATABASE_URL, log it and point at an
// address that fails to connect, instead of silently using a known login.
if (!process.env.DATABASE_URL) {
  console.error('[DB] DATABASE_URL is not set -- database calls will fail until it is.');
}
const DB_URL = process.env.DATABASE_URL || 'postgresql://localhost:5433/database_url_not_set';

declare global {
  // eslint-disable-next-line no-var
  var __prisma: PrismaClient | undefined;
}

function createPrismaClient() {
  // Default pg pool max is 10 — far too low once concurrent users start
  // stacking up (each request holds a connection for the duration of its
  // queries), causing requests to queue behind the pool instead of failing
  // fast or running in parallel. 20 gives real headroom while staying well
  // under Postgres's default max_connections (100), leaving room for the
  // other pools in this app (jira-pg-api.ts's raw pool, email pollers, etc).
  // connectionTimeoutMillis bounds how long a query waits for a free connection
  // in the pool — without it (pg's default is 0 = wait forever), a saturated or
  // exhausted pool makes every request hang indefinitely instead of failing fast.
  const adapter = new PrismaPg({ connectionString: DB_URL, max: 20, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
  return new PrismaClient({ adapter });
}

// Reuse client across HMR reloads in development
export const db: PrismaClient = globalThis.__prisma ?? createPrismaClient();
if (process.env.NODE_ENV !== 'production') globalThis.__prisma = db;
