import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TARGETS_PATH = path.join(ROOT, 'config', 'targets.json');
const STATUS_PATH = path.join(ROOT, 'data', 'status.json');
const KEEPALIVE_PATH = path.join(ROOT, 'data', 'keepalive.json');

const TIMEOUT_MS = Number(process.env.PING_TIMEOUT_MS || 15000);
const RETRIES = Number(process.env.PING_RETRIES || 2);
const ONLY_SLUG = (process.env.PING_TARGET_SLUG || '').trim();

function buildPingRequest(target) {
  const rawUrl = (target.url || (target.urlSecretName ? process.env[target.urlSecretName] : '') || '').trim();
  if (!rawUrl) {
    return { skip: true, reason: target.urlSecretName ? `Secret ${target.urlSecretName} is not configured` : 'No URL configured' };
  }

  const baseUrl = rawUrl.replace(/\/+$/, '');
  const headers = {
    'User-Agent': 'Supabase-Pinger/2.0 (GitHub-Actions-KeepAlive)',
    'Accept': 'application/json, text/plain, */*',
  };

  if (target.type === 'supabase') {
    const apiKey = (
      (target.apiKeySecretName ? process.env[target.apiKeySecretName] : '') ||
      target.anonKey ||
      process.env.SUPABASE_ANON_KEY ||
      ''
    ).trim();

    if (apiKey) {
      headers['apikey'] = apiKey;
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const table = (target.table || '').trim();
    const primaryUrl = table
      ? `${baseUrl}/rest/v1/${encodeURIComponent(table)}?select=*&limit=1`
      : `${baseUrl}/rest/v1/`;

    // Fallback hits Auth health endpoint so even projects without a heartbeat table wake Postgres/Auth cleanly
    const fallbackUrl = `${baseUrl}/auth/v1/health`;
    return { skip: false, url: primaryUrl, fallbackUrl, method: target.method || 'GET', headers };
  }

  if (target.customHeaders && typeof target.customHeaders === 'object') {
    for (const [k, v] of Object.entries(target.customHeaders)) {
      if (typeof k === 'string' && typeof v === 'string' && k.trim()) {
        headers[k.trim()] = v;
      }
    }
  }

  return { skip: false, url: baseUrl, fallbackUrl: null, method: target.method || 'GET', headers };
}

async function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const start = Date.now();
  try {
    const res = await fetch(url, { ...options, signal: controller.signal, redirect: 'follow' });
    const latencyMs = Date.now() - start;
    return { ok: true, status: res.status, latencyMs };
  } catch (err) {
    return { ok: false, status: 0, latencyMs: Date.now() - start, error: err?.name === 'AbortError' ? `Timeout (${TIMEOUT_MS}ms)` : String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

export async function pingSingleTarget(target) {
  const checkedAt = new Date().toISOString();
  if (target.enabled === false) {
    return {
      id: target.id,
      slug: target.slug,
      name: target.name,
      type: target.type,
      state: 'skipped',
      httpStatus: null,
      latencyMs: null,
      message: 'Paused in configuration',
      checkedAt,
    };
  }

  const req = buildPingRequest(target);
  if (req.skip) {
    return {
      id: target.id,
      slug: target.slug,
      name: target.name,
      type: target.type,
      state: 'skipped',
      httpStatus: null,
      latencyMs: null,
      message: req.reason,
      checkedAt,
    };
  }

  const expected = Array.isArray(target.expectedStatus) && target.expectedStatus.length
    ? target.expectedStatus
    : target.type === 'supabase'
      ? [200, 204, 206, 401, 404]
      : [200, 201, 202, 204, 301, 302, 304];

  let lastAttempt = null;
  for (let attempt = 1; attempt <= RETRIES + 1; attempt++) {
    lastAttempt = await fetchWithTimeout(req.url, { method: req.method, headers: req.headers });
    if (lastAttempt.ok && expected.includes(lastAttempt.status)) {
      return {
        id: target.id,
        slug: target.slug,
        name: target.name,
        type: target.type,
        state: 'healthy',
        httpStatus: lastAttempt.status,
        latencyMs: lastAttempt.latencyMs,
        endpoint: req.url.replace(/\?.*$/, ''),
        message: `Responded HTTP ${lastAttempt.status} in ${lastAttempt.latencyMs}ms`,
        checkedAt,
      };
    }

    if (req.fallbackUrl && (!lastAttempt.ok || lastAttempt.status >= 500 || lastAttempt.status === 404)) {
      const fb = await fetchWithTimeout(req.fallbackUrl, { method: 'GET', headers: req.headers });
      if (fb.ok && fb.status >= 200 && fb.status < 500) {
        return {
          id: target.id,
          slug: target.slug,
          name: target.name,
          type: target.type,
          state: 'healthy',
          httpStatus: fb.status,
          latencyMs: fb.latencyMs,
          endpoint: req.fallbackUrl,
          message: `Woke via fallback health endpoint (HTTP ${fb.status}, ${fb.latencyMs}ms)`,
          checkedAt,
        };
      }
    }

    if (attempt <= RETRIES) {
      await new Promise((r) => setTimeout(r, attempt * 1500));
    }
  }

  return {
    id: target.id,
    slug: target.slug,
    name: target.name,
    type: target.type,
    state: 'degraded',
    httpStatus: lastAttempt?.status || 0,
    latencyMs: lastAttempt?.latencyMs || null,
    endpoint: req.url.replace(/\?.*$/, ''),
    message: lastAttempt?.error || `Unexpected HTTP ${lastAttempt?.status}`,
    checkedAt,
  };
}

async function runCli() {
  const cfg = JSON.parse(await fs.readFile(TARGETS_PATH, 'utf8'));
  const targets = ONLY_SLUG
    ? (cfg.targets || []).filter((t) => t.slug === ONLY_SLUG)
    : (cfg.targets || []);

  let existingStatus = { results: [], history: [] };
  try {
    existingStatus = JSON.parse(await fs.readFile(STATUS_PATH, 'utf8'));
  } catch {}

  const freshResults = [];
  for (const target of targets) {
    const res = await pingSingleTarget(target);
    freshResults.push(res);
    console.log(`[${res.state.toUpperCase()}] ${res.name} (${res.slug}): ${res.message}`);
  }

  // Merge when running for a single slug so other targets' latest status is preserved
  const mergedMap = new Map((existingStatus.results || []).map((r) => [r.slug || r.id, r]));
  for (const res of freshResults) {
    mergedMap.set(res.slug || res.id, res);
  }
  const mergedResults = [...mergedMap.values()];

  const summary = {
    total: mergedResults.length,
    healthy: mergedResults.filter((r) => r.state === 'healthy').length,
    degraded: mergedResults.filter((r) => r.state === 'degraded').length,
    skipped: mergedResults.filter((r) => r.state === 'skipped').length,
  };

  const now = new Date().toISOString();
  const historyEntry = {
    at: now,
    scope: ONLY_SLUG || 'all',
    healthy: freshResults.filter((r) => r.state === 'healthy').length,
    degraded: freshResults.filter((r) => r.state === 'degraded').length,
    skipped: freshResults.filter((r) => r.state === 'skipped').length,
  };

  const history = [historyEntry, ...(existingStatus.history || [])].slice(0, 60);
  await fs.mkdir(path.dirname(STATUS_PATH), { recursive: true });
  await fs.writeFile(STATUS_PATH, JSON.stringify({ updatedAt: now, summary, results: mergedResults, history }, null, 2) + '\n', 'utf8');

  let keepaliveRuns = 1;
  try {
    const prev = JSON.parse(await fs.readFile(KEEPALIVE_PATH, 'utf8'));
    keepaliveRuns = (Number(prev.runs) || 0) + 1;
  } catch {}
  await fs.writeFile(
    KEEPALIVE_PATH,
    JSON.stringify({
      guard: 'active',
      lastKeepaliveAt: now,
      reason: 'Prevents GitHub Actions from auto-disabling scheduled workflows after 60 days of repository inactivity.',
      runs: keepaliveRuns,
    }, null, 2) + '\n',
    'utf8'
  );

  if (freshResults.some((r) => r.state === 'degraded') && process.env.FAIL_ON_DEGRADED === 'true') {
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
