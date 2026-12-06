import { readFileSync } from 'node:fs';

/**
 * Postgres TLS options for `pg.Pool`.
 *
 * Remote connections verify the server certificate by default. Supply a CA via
 * `DATABASE_SSL_CA` (PEM) or `DATABASE_SSL_CA_PATH` / `PGSSLROOTCERT` (file)
 * for self-signed or private CAs. Set `DATABASE_SSL_REJECT_UNAUTHORIZED=false`
 * only as an explicit, warned opt-out.
 */
export type PgSslOption =
  | false
  | {
      rejectUnauthorized: boolean;
      ca?: string;
    };

export interface ResolvePgSslOptions {
  databaseUrl: string;
  env?: NodeJS.ProcessEnv;
  warn?: (message: string) => void;
  readFile?: (path: string) => string;
}

function isLocalDatabaseUrl(databaseUrl: string): boolean {
  try {
    // Node's URL.hostname keeps brackets for IPv6 (e.g. "[::1]").
    const host = new URL(databaseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    // Match the previous heuristic for non-URL connection strings.
    return /(?:^|[@/])localhost(?:[:/]|$)/i.test(databaseUrl);
  }
}

function parseEnvBool(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === '') return undefined;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  return undefined;
}

/**
 * Resolve `pg` SSL settings from the connection URL and environment.
 *
 * - Localhost / loopback: SSL disabled (local Postgres typically has no TLS).
 * - Remote: TLS with `rejectUnauthorized: true` by default.
 * - Optional CA: `DATABASE_SSL_CA`, `DATABASE_SSL_CA_PATH`, or `PGSSLROOTCERT`.
 * - Opt-out: `DATABASE_SSL_REJECT_UNAUTHORIZED=false` (logs a warning).
 */
export function resolvePgSsl(options: ResolvePgSslOptions): PgSslOption {
  const env = options.env ?? process.env;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'));

  if (isLocalDatabaseUrl(options.databaseUrl)) {
    return false;
  }

  const rejectUnauthorized = parseEnvBool(env.DATABASE_SSL_REJECT_UNAUTHORIZED) ?? true;

  if (!rejectUnauthorized) {
    warn(
      '[db] DATABASE_SSL_REJECT_UNAUTHORIZED=false: Postgres TLS peer certificate ' +
        'verification is disabled. Connections are vulnerable to MITM. Prefer setting ' +
        'DATABASE_SSL_CA or DATABASE_SSL_CA_PATH (or PGSSLROOTCERT) instead.',
    );
  }

  const ssl: { rejectUnauthorized: boolean; ca?: string } = { rejectUnauthorized };

  const caPem = env.DATABASE_SSL_CA?.trim();
  const caPath = env.DATABASE_SSL_CA_PATH?.trim() || env.PGSSLROOTCERT?.trim();

  if (caPem) {
    ssl.ca = caPem;
  } else if (caPath) {
    ssl.ca = readFile(caPath);
  }

  return ssl;
}
