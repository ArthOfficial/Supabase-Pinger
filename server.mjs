import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { pingSingleTarget } from './scripts/ping-targets.mjs';
import {
  generateWorkflowYaml,
  removeWorkflowForSlug,
  sanitizeSlug,
  writeWorkflowForTarget,
} from './scripts/workflow-generator.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const TARGETS_PATH = path.join(ROOT, 'config', 'targets.json');
const STATUS_PATH = path.join(ROOT, 'data', 'status.json');
const KEEPALIVE_PATH = path.join(ROOT, 'data', 'keepalive.json');
const WORKFLOWS_DIR = path.join(ROOT, '.github', 'workflows');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.yml': 'text/yaml; charset=utf-8',
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 1024) throw new Error('Request payload too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJsonFile(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

async function listWorkflowFiles() {
  try {
    const entries = await fs.readdir(WORKFLOWS_DIR, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
        const full = path.join(WORKFLOWS_DIR, entry.name);
        const content = await fs.readFile(full, 'utf8');
        files.push({
          name: entry.name,
          path: `.github/workflows/${entry.name}`,
          bytes: Buffer.byteLength(content, 'utf8'),
          content,
        });
      }
    }
    return files.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

async function getGitInfo() {
  try {
    const [{ stdout: remote }, { stdout: branch }, { stdout: status }] = await Promise.all([
      execFileAsync('git', ['remote', 'get-url', 'origin'], { cwd: ROOT }),
      execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT }),
      execFileAsync('git', ['status', '--short'], { cwd: ROOT }),
    ]);
    const match = remote.trim().match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i);
    return {
      available: true,
      repo: match ? match[1] : 'ArthOfficial/Supabase-Pinger',
      branch: branch.trim() || 'main',
      dirtyFiles: status.trim() ? status.trim().split(/\r?\n/) : [],
    };
  } catch {
    return {
      available: false,
      repo: 'ArthOfficial/Supabase-Pinger',
      branch: 'main',
      dirtyFiles: [],
    };
  }
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/api/state') {
    const [config, status, keepalive, workflows, git] = await Promise.all([
      readJsonFile(TARGETS_PATH, { version: 1, repo: 'ArthOfficial/Supabase-Pinger', targets: [] }),
      readJsonFile(STATUS_PATH, { updatedAt: null, summary: { total: 0, healthy: 0, degraded: 0, skipped: 0 }, results: [], history: [] }),
      readJsonFile(KEEPALIVE_PATH, { guard: 'active', lastKeepaliveAt: null, runs: 0 }),
      listWorkflowFiles(),
      getGitInfo(),
    ]);
    return sendJson(res, 200, { mode: 'local', config, status, keepalive, workflows, git });
  }

  if (req.method === 'POST' && pathname === '/api/preview-yaml') {
    const body = await readJsonBody(req);
    const slug = sanitizeSlug(body.slug || body.name || 'target');
    const yaml = generateWorkflowYaml({ ...body, slug });
    return sendJson(res, 200, { slug, path: `.github/workflows/ping-${slug}.yml`, yaml });
  }

  if (req.method === 'POST' && pathname === '/api/targets') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Target name is required.' });

    const slug = sanitizeSlug(body.slug || name);
    const type = body.type === 'app' ? 'app' : 'supabase';
    const rawUrl = String(body.url || '').trim();
    const urlSecretName = String(body.urlSecretName || '').trim().replace(/[^A-Z0-9_]/gi, '');
    if (!rawUrl && !urlSecretName) {
      return sendJson(res, 400, { error: 'Provide either a target URL or a GitHub Secret name.' });
    }
    if (rawUrl && !/^https?:\/\/.+/i.test(rawUrl)) {
      return sendJson(res, 400, { error: 'URL must start with https:// or http://' });
    }

    const config = await readJsonFile(TARGETS_PATH, { version: 1, repo: 'ArthOfficial/Supabase-Pinger', targets: [] });
    const existingIdx = (config.targets || []).findIndex((t) => t.slug === slug);

    const target = {
      id: existingIdx >= 0 ? config.targets[existingIdx].id : `tgt_${Date.now().toString(36)}_${slug}`,
      name,
      slug,
      type,
      enabled: body.enabled !== false,
      url: rawUrl,
      urlSecretName,
      apiKeySecretName: String(body.apiKeySecretName || '').trim().replace(/[^A-Z0-9_]/gi, ''),
      table: type === 'supabase' ? String(body.table || 'heartbeat').trim() : '',
      cron: String(body.cron || '0 6 */3 * *').trim(),
      scheduleLabel: String(body.scheduleLabel || body.cron || 'Every 3 days at 06:00 UTC').trim(),
      method: (body.method || 'GET').toUpperCase(),
      expectedStatus: type === 'supabase' ? [200, 204, 206, 401, 404] : [200, 201, 202, 204, 301, 302, 304],
      createDedicatedWorkflow: body.createDedicatedWorkflow !== false,
      notes: String(body.notes || '').trim(),
      updatedAt: new Date().toISOString(),
    };

    if (existingIdx >= 0) {
      config.targets[existingIdx] = target;
    } else {
      config.targets.push(target);
    }

    await writeJsonFile(TARGETS_PATH, config);

    let workflow = null;
    if (target.createDedicatedWorkflow) {
      workflow = await writeWorkflowForTarget(target);
    }

    return sendJson(res, 200, {
      ok: true,
      target,
      workflow,
      message: workflow
        ? `Saved "${name}" and generated ${workflow.relativePath}`
        : `Saved "${name}" to config/targets.json`,
    });
  }

  const toggleMatch = pathname.match(/^\/api\/targets\/([a-z0-9-]+)\/toggle$/i);
  if (req.method === 'POST' && toggleMatch) {
    const slug = sanitizeSlug(toggleMatch[1]);
    const config = await readJsonFile(TARGETS_PATH, { version: 1, repo: 'ArthOfficial/Supabase-Pinger', targets: [] });
    const target = (config.targets || []).find((t) => t.slug === slug);
    if (!target) return sendJson(res, 404, { error: 'Target not found.' });
    target.enabled = !target.enabled;
    target.updatedAt = new Date().toISOString();
    await writeJsonFile(TARGETS_PATH, config);
    return sendJson(res, 200, { ok: true, target });
  }

  const deleteMatch = pathname.match(/^\/api\/targets\/([a-z0-9-]+)$/i);
  if (req.method === 'DELETE' && deleteMatch) {
    const slug = sanitizeSlug(deleteMatch[1]);
    const config = await readJsonFile(TARGETS_PATH, { version: 1, repo: 'ArthOfficial/Supabase-Pinger', targets: [] });
    const before = (config.targets || []).length;
    config.targets = (config.targets || []).filter((t) => t.slug !== slug);
    if (config.targets.length === before) return sendJson(res, 404, { error: 'Target not found.' });

    await writeJsonFile(TARGETS_PATH, config);
    const removedWorkflow = await removeWorkflowForSlug(slug);
    return sendJson(res, 200, { ok: true, slug, removedWorkflow });
  }

  if (req.method === 'POST' && pathname === '/api/ping') {
    const body = await readJsonBody(req);
    const config = await readJsonFile(TARGETS_PATH, { version: 1, repo: 'ArthOfficial/Supabase-Pinger', targets: [] });
    let targetsToPing = [];

    if (body.adHocTarget) {
      targetsToPing = [body.adHocTarget];
    } else if (body.slug) {
      const found = (config.targets || []).find((t) => t.slug === body.slug);
      if (!found) return sendJson(res, 404, { error: 'Target not found.' });
      targetsToPing = [found];
    } else {
      targetsToPing = config.targets || [];
    }

    const results = [];
    for (const target of targetsToPing) {
      results.push(await pingSingleTarget(target));
    }

    if (!body.adHocTarget) {
      const prev = await readJsonFile(STATUS_PATH, { results: [], history: [] });
      const map = new Map((prev.results || []).map((r) => [r.slug || r.id, r]));
      for (const r of results) map.set(r.slug || r.id, r);
      const merged = [...map.values()];
      const now = new Date().toISOString();
      const summary = {
        total: merged.length,
        healthy: merged.filter((r) => r.state === 'healthy').length,
        degraded: merged.filter((r) => r.state === 'degraded').length,
        skipped: merged.filter((r) => r.state === 'skipped').length,
      };
      const history = [
        {
          at: now,
          scope: body.slug || 'local-dashboard',
          healthy: results.filter((r) => r.state === 'healthy').length,
          degraded: results.filter((r) => r.state === 'degraded').length,
          skipped: results.filter((r) => r.state === 'skipped').length,
        },
        ...(prev.history || []),
      ].slice(0, 60);
      await writeJsonFile(STATUS_PATH, { updatedAt: now, summary, results: merged, history });
    }

    return sendJson(res, 200, { ok: true, results });
  }

  if (req.method === 'POST' && pathname === '/api/git/push') {
    const body = await readJsonBody(req);
    const message = String(body.message || 'chore(pinger): sync keep-alive targets and workflows').replace(/[\r\n]+/g, ' ').slice(0, 120);
    try {
      await execFileAsync('git', ['add', 'config/targets.json', 'data/status.json', 'data/keepalive.json', '.github/workflows'], { cwd: ROOT });
      const { stdout: staged } = await execFileAsync('git', ['diff', '--cached', '--name-only'], { cwd: ROOT });
      if (!staged.trim()) {
        return sendJson(res, 200, { ok: true, pushed: false, message: 'Already up to date — no workflow or target changes to push.' });
      }
      await execFileAsync('git', ['commit', '-m', message], { cwd: ROOT });
      await execFileAsync('git', ['push', 'origin', 'HEAD:main'], { cwd: ROOT });
      return sendJson(res, 200, { ok: true, pushed: true, files: staged.trim().split(/\r?\n/), message: 'Committed and pushed to GitHub Actions!' });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err?.stderr || err?.message || 'Git push failed.' });
    }
  }

  return sendJson(res, 404, { error: 'Unknown API route.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
    if (url.pathname.startsWith('/api/')) {
      return await handleApi(req, res, url);
    }

    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const safePath = path.resolve(ROOT, rel);
    if (!safePath.startsWith(ROOT)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    try {
      const stat = await fs.stat(safePath);
      const targetFile = stat.isDirectory() ? path.join(safePath, 'index.html') : safePath;
      const ext = path.extname(targetFile).toLowerCase();
      const body = await fs.readFile(targetFile);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  } catch (err) {
    sendJson(res, 500, { error: err?.message || 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Supabase-Pinger Dashboard running at: http://${HOST}:${PORT}\n`);
});
