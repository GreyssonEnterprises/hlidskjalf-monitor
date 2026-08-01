import assert from 'node:assert/strict';
import test from 'node:test';

import { checkFreshness, evaluateSource, parseSeedTimestamp } from '../scripts/check-freshness.mjs';

class FakeRedis {
  constructor(values) {
    this.values = new Map(Object.entries(values));
  }

  async get(key) {
    return this.values.get(key) ?? null;
  }
}

test('parseSeedTimestamp reads numeric, seed-meta, and envelope metadata', () => {
  assert.equal(parseSeedTimestamp('1782773102381'), 1782773102381);
  assert.equal(parseSeedTimestamp('{"fetchedAt":1782773102381,"recordCount":50}'), 1782773102381);
  assert.equal(parseSeedTimestamp('{"_seed":{"fetchedAt":1782773102381,"recordCount":50},"data":{}}'), 1782773102381);
  assert.equal(parseSeedTimestamp('{"recordCount":50}'), null);
});

test('evaluateSource prefers seed-meta and does not flag fresh metadata', async () => {
  const now = 1_800_000;
  const redis = new FakeRedis({
    'seed-meta:weather:alerts': JSON.stringify({ fetchedAt: now - 5 * 60_000, recordCount: 50 }),
    'weather:alerts:v1': JSON.stringify({ _seed: { fetchedAt: now - 90 * 60_000, recordCount: 50 } }),
  });

  const result = await evaluateSource(redis, {
    source: 'weather-alerts',
    label: 'weather-alerts',
    thresholdMs: 30 * 60_000,
    metaKey: 'seed-meta:weather:alerts',
    canonicalKey: 'weather:alerts:v1',
    legacyKey: 'seed:lastrun:weather-alerts',
  }, now);

  assert.equal(result.stale, false);
  assert.equal(result.key, 'seed-meta:weather:alerts');
});

test('checkFreshness falls back to canonical envelope and reports missing metadata', async () => {
  const now = 10_000_000;
  const redis = new FakeRedis({
    'prediction:markets-bootstrap:v1': JSON.stringify({
      _seed: { fetchedAt: now - 15 * 60_000, recordCount: 75 },
      data: {},
    }),
  });

  const stale = await checkFreshness(redis, [
    {
      source: 'prediction-markets',
      label: 'prediction-markets',
      thresholdMs: 60 * 60_000,
      metaKey: 'seed-meta:prediction:markets',
      canonicalKey: 'prediction:markets-bootstrap:v1',
      legacyKey: 'seed:lastrun:prediction-markets',
    },
    {
      source: 'conflict-intel',
      label: 'conflict-intel',
      thresholdMs: 60 * 60_000,
      metaKey: 'seed-meta:conflict:acled-intel',
      canonicalKey: 'conflict:acled:v1:all:0:0',
      legacyKey: 'seed:lastrun:conflict-intel',
    },
  ], now);

  assert.deepEqual(stale.map((entry) => entry.source), ['conflict-intel']);
  assert.equal(stale[0].reason, 'metadata missing');
});
