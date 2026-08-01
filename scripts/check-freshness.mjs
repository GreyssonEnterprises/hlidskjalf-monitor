#!/usr/bin/env node
// Freshness watchdog: scans Redis seed metadata and alerts via Slack when any
// tracked source is older than its threshold.
//
// Run on a 15-minute CronJob. Env:
//   REDIS_URL              — defaults to redis://redis-svc.hlidskjalf-monitor.svc:6379
//   SLACK_ALERTS_WEBHOOK   — Slack Incoming Webhook URL (required for alerts)

import Redis from 'ioredis';
import { pathToFileURL } from 'node:url';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://redis-svc.hlidskjalf-monitor.svc:6379';
const SLACK_ALERTS_WEBHOOK = process.env.SLACK_ALERTS_WEBHOOK ?? '';

// Tracked sources with per-source staleness thresholds in milliseconds. Prefer
// the current seed-meta contract and fall back to canonical envelopes and the
// retired seed:lastrun keys so old images don't go dark during rollouts.
export const TRACKED = [
  {
    source: 'conflict-intel',
    label: 'conflict-intel',
    thresholdMs: 60 * 60 * 1000,
    metaKey: 'seed-meta:conflict:acled-intel',
    canonicalKey: 'conflict:acled:v1:all:0:0',
    legacyKey: 'seed:lastrun:conflict-intel',
  },
  {
    source: 'weather-alerts',
    label: 'weather-alerts',
    thresholdMs: 30 * 60 * 1000,
    metaKey: 'seed-meta:weather:alerts',
    canonicalKey: 'weather:alerts:v1',
    legacyKey: 'seed:lastrun:weather-alerts',
  },
  {
    source: 'prediction-markets',
    label: 'prediction-markets',
    thresholdMs: 60 * 60 * 1000,
    metaKey: 'seed-meta:prediction:markets',
    canonicalKey: 'prediction:markets-bootstrap:v1',
    legacyKey: 'seed:lastrun:prediction-markets',
  },
  {
    source: 'military-flights',
    label: 'military-flights',
    thresholdMs: 60 * 60 * 1000,
    metaKey: 'seed-meta:military:flights',
    canonicalKey: 'military:flights:v1',
    legacyKey: 'seed:lastrun:military-flights',
  },
  {
    source: 'climate-anomalies',
    label: 'climate-anomalies',
    thresholdMs: 60 * 60 * 1000,
    metaKey: 'seed-meta:climate:anomalies',
    canonicalKey: 'climate:anomalies:v2',
    legacyKey: 'seed:lastrun:climate-anomalies',
  },
  {
    source: 'portwatch',
    label: 'portwatch',
    thresholdMs: 60 * 60 * 1000,
    metaKey: 'seed-meta:supply_chain:portwatch',
    canonicalKey: 'supply_chain:portwatch:v1',
    legacyKey: 'seed:lastrun:portwatch',
  },
];

const fmtAge = (ms) => {
  if (!Number.isFinite(ms)) return 'never';
  const min = Math.floor(ms / 60000);
  if (min < 90) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 36) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
};

async function postSlack(stale) {
  if (!SLACK_ALERTS_WEBHOOK) {
    console.warn('[freshness] SLACK_ALERTS_WEBHOOK not set — skipping post');
    return;
  }
  const lines = stale.map(
    (s) => `• \`${s.label ?? s.source}\` — last good seed ${fmtAge(s.age)} ago (threshold ${fmtAge(s.thresholdMs)}${s.reason ? `, ${s.reason}` : ''})`,
  );
  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `:warning: ${stale.length} stale data source(s)` },
    },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: lines.join('\n') },
    },
    {
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `checked at ${new Date().toISOString()} · namespace hlidskjalf-monitor` },
      ],
    },
  ];

  const res = await fetch(SLACK_ALERTS_WEBHOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: `[hlidskjalf] ${stale.length} stale source(s)`, blocks }),
  });
  if (!res.ok) {
    console.error('[freshness] slack post failed', res.status, await res.text().catch(() => ''));
  }
}

export function parseSeedTimestamp(raw) {
  if (raw == null || raw === '') return null;
  const numeric = Number.parseInt(raw, 10);
  if (Number.isFinite(numeric) && String(numeric) === String(raw).trim()) {
    return numeric;
  }

  try {
    const parsed = JSON.parse(raw);
    const direct = parsed?.fetchedAt;
    if (Number.isFinite(direct)) return direct;
    const envelope = parsed?._seed?.fetchedAt;
    if (Number.isFinite(envelope)) return envelope;
  } catch {
    return null;
  }

  return null;
}

export async function evaluateSource(redis, tracked, now = Date.now()) {
  const keys = [tracked.metaKey, tracked.canonicalKey, tracked.legacyKey].filter(Boolean);

  for (const key of keys) {
    const raw = await redis.get(key);
    const fetchedAt = parseSeedTimestamp(raw);
    if (!fetchedAt) continue;

    const age = now - fetchedAt;
    return {
      ...tracked,
      key,
      fetchedAt,
      age,
      stale: age > tracked.thresholdMs,
    };
  }

  return {
    ...tracked,
    key: keys[0],
    fetchedAt: null,
    age: Infinity,
    stale: true,
    reason: 'metadata missing',
  };
}

export async function checkFreshness(redis, trackedSources = TRACKED, now = Date.now()) {
  const results = [];

  for (const tracked of trackedSources) {
    results.push(await evaluateSource(redis, tracked, now));
  }

  return results.filter((result) => result.stale);
}

async function main() {
  const redis = new Redis(REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });

  try {
    await redis.connect();
  } catch (err) {
    console.error('[freshness] redis connect failed:', err.message);
    process.exit(1);
  }

  const stale = [];

  for (const t of TRACKED) {
    try {
      const result = await evaluateSource(redis, t);
      if (result.stale) stale.push(result);
    } catch (err) {
      console.error(`[freshness] redis check ${t.source} failed:`, err.message);
      stale.push({ ...t, age: Infinity, reason: 'redis read failed' });
    }
  }

  if (stale.length === 0) {
    console.log('[freshness] all tracked sources fresh');
    await redis.quit();
    return;
  }

  console.warn('[freshness] stale sources:', stale.map((s) => s.source).join(', '));
  await postSlack(stale);
  await redis.quit();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[freshness] fatal:', err);
    process.exit(1);
  });
}
