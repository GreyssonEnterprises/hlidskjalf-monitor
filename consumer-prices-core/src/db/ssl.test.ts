import { describe, it, expect, vi } from 'vitest';
import { resolvePgSsl } from './ssl.js';

const REMOTE_URL = 'postgresql://user:pass@db.example.com:5432/consumer_prices';
const LOCAL_URL = 'postgresql://user:pass@localhost:5432/consumer_prices';

describe('resolvePgSsl', () => {
  it('disables SSL for localhost', () => {
    expect(resolvePgSsl({ databaseUrl: LOCAL_URL, env: {} })).toBe(false);
  });

  it('disables SSL for 127.0.0.1 and ::1', () => {
    expect(
      resolvePgSsl({
        databaseUrl: 'postgresql://user:pass@127.0.0.1:5432/db',
        env: {},
      }),
    ).toBe(false);
    expect(
      resolvePgSsl({
        databaseUrl: 'postgresql://user:pass@[::1]:5432/db',
        env: {},
      }),
    ).toBe(false);
  });

  it('enables certificate verification by default for remote hosts', () => {
    expect(resolvePgSsl({ databaseUrl: REMOTE_URL, env: {} })).toEqual({
      rejectUnauthorized: true,
    });
  });

  it('loads CA PEM from DATABASE_SSL_CA', () => {
    const ca = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
    expect(
      resolvePgSsl({
        databaseUrl: REMOTE_URL,
        env: { DATABASE_SSL_CA: ca },
      }),
    ).toEqual({ rejectUnauthorized: true, ca });
  });

  it('loads CA from DATABASE_SSL_CA_PATH', () => {
    const readFile = vi.fn(() => 'CA_FROM_PATH');
    expect(
      resolvePgSsl({
        databaseUrl: REMOTE_URL,
        env: { DATABASE_SSL_CA_PATH: '/secrets/ca.pem' },
        readFile,
      }),
    ).toEqual({ rejectUnauthorized: true, ca: 'CA_FROM_PATH' });
    expect(readFile).toHaveBeenCalledWith('/secrets/ca.pem');
  });

  it('falls back to PGSSLROOTCERT when DATABASE_SSL_CA_PATH is unset', () => {
    const readFile = vi.fn(() => 'CA_FROM_PGSSLROOTCERT');
    expect(
      resolvePgSsl({
        databaseUrl: REMOTE_URL,
        env: { PGSSLROOTCERT: '/etc/ssl/certs/pg-ca.pem' },
        readFile,
      }),
    ).toEqual({ rejectUnauthorized: true, ca: 'CA_FROM_PGSSLROOTCERT' });
    expect(readFile).toHaveBeenCalledWith('/etc/ssl/certs/pg-ca.pem');
  });

  it('prefers DATABASE_SSL_CA over path-based CA sources', () => {
    const readFile = vi.fn(() => 'SHOULD_NOT_READ');
    expect(
      resolvePgSsl({
        databaseUrl: REMOTE_URL,
        env: {
          DATABASE_SSL_CA: 'INLINE_CA',
          DATABASE_SSL_CA_PATH: '/secrets/ca.pem',
          PGSSLROOTCERT: '/etc/ssl/certs/pg-ca.pem',
        },
        readFile,
      }),
    ).toEqual({ rejectUnauthorized: true, ca: 'INLINE_CA' });
    expect(readFile).not.toHaveBeenCalled();
  });

  it('allows explicit opt-out and logs a warning', () => {
    const warn = vi.fn();
    expect(
      resolvePgSsl({
        databaseUrl: REMOTE_URL,
        env: { DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' },
        warn,
      }),
    ).toEqual({ rejectUnauthorized: false });
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][0])).toContain('DATABASE_SSL_REJECT_UNAUTHORIZED=false');
    expect(String(warn.mock.calls[0][0])).toContain('verification is disabled');
  });

  it('does not warn when verification stays enabled', () => {
    const warn = vi.fn();
    resolvePgSsl({
      databaseUrl: REMOTE_URL,
      env: { DATABASE_SSL_REJECT_UNAUTHORIZED: 'true' },
      warn,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps verification on for unrecognized DATABASE_SSL_REJECT_UNAUTHORIZED values', () => {
    const warn = vi.fn();
    expect(
      resolvePgSsl({
        databaseUrl: REMOTE_URL,
        env: { DATABASE_SSL_REJECT_UNAUTHORIZED: 'maybe' },
        warn,
      }),
    ).toEqual({ rejectUnauthorized: true });
    expect(warn).not.toHaveBeenCalled();
  });
});
