// KIRA Manhwa Studio — render bridge worker
// POST /render  (body: application/zip)  -> uploads input.zip to the repo, returns {run}
// GET  /status?run=ID&chapter=97&variant=v2 -> {status, conclusion, videoUrl, pagesUrl}
// GET  /health
// Secrets: GH_TOKEN (fine-grained PAT, this repo only: Contents R/W + Actions R)

const REPO = 'kiraorganization/manhwa-studio';
const ALLOW = 'https://kiraorganization.github.io';
const API = 'https://api.github.com';
const MAX_BYTES = 60 * 1024 * 1024;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = {
      'Access-Control-Allow-Origin': ALLOW,
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      if (url.pathname === '/health') {
        return json({ ok: true, repo: REPO, hasToken: !!env.GH_TOKEN }, 200, cors);
      }
      if (url.pathname === '/render' && req.method === 'POST') {
        return await handleRender(req, env, cors);
      }
      if (url.pathname === '/status') {
        return await handleStatus(url, env, cors);
      }
      return json({ error: 'not_found' }, 404, cors);
    } catch (e) {
      return json({ error: 'worker_exception', message: String((e && e.message) || e) }, 500, cors);
    }
  },
};

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function gh(path, env, method = 'GET', body) {
  const r = await fetch(API + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + env.GH_TOKEN,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'kira-render-worker',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch (_) { parsed = { raw: text.slice(0, 400) }; }
  return { ok: r.ok, status: r.status, body: parsed };
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

async function handleRender(req, env, cors) {
  const buf = await req.arrayBuffer();
  if (!buf.byteLength) return json({ error: 'empty_body' }, 400, cors);
  if (buf.byteLength > MAX_BYTES) return json({ error: 'too_large', bytes: buf.byteLength }, 413, cors);

  const cur = await gh('/repos/' + REPO + '/contents/input.zip?ref=main', env);
  const payload = {
    message: 'render: studio ' + new Date().toISOString(),
    content: toBase64(buf),
    branch: 'main',
  };
  if (cur.ok && cur.body && cur.body.sha) payload.sha = cur.body.sha;

  const put = await gh('/repos/' + REPO + '/contents/input.zip', env, 'PUT', payload);
  if (!put.ok) {
    return json({
      error: 'upload_failed',
      status: put.status,
      detail: (put.body && put.body.message) || 'unknown',
    }, 502, cors);
  }
  const sha = put.body && put.body.commit && put.body.commit.sha;

  let run = null;
  for (let i = 0; i < 6 && !run; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    const runs = await gh('/repos/' + REPO + '/actions/runs?head_sha=' + sha + '&per_page=8', env);
    const list = (runs.body && runs.body.workflow_runs) || [];
    run = list.find((x) => x.name === 'render-video') || null;
  }

  return json({
    ok: true,
    commit: sha,
    bytes: buf.byteLength,
    run: run ? { id: run.id, number: run.run_number, status: run.status } : null,
  }, 200, cors);
}

async function handleStatus(url, env, cors) {
  const id = url.searchParams.get('run');
  const chapter = (url.searchParams.get('chapter') || '1').replace(/[^0-9]/g, '') || '1';
  const variant = url.searchParams.get('variant') === 'v1' ? 'v1' : 'v2';
  if (!id) return json({ error: 'missing_run' }, 400, cors);

  const r = await gh('/repos/' + REPO + '/actions/runs/' + encodeURIComponent(id), env);
  if (!r.ok) return json({ error: 'run_not_found', status: r.status }, 404, cors);

  const run = r.body || {};
  const name = 'ch' + chapter + (variant === 'v2' ? '-v2' : '');
  const out = {
    run: id,
    status: run.status,
    conclusion: run.conclusion || null,
    updated: run.updated_at || null,
    name,
  };

  if (run.status === 'completed' && run.conclusion === 'success') {
    const head = await gh('/repos/' + REPO + '/contents/renders/' + name + '.mp4?ref=main', env);
    if (head.ok && head.body) {
      out.size = head.body.size;
      out.pagesUrl = 'https://kiraorganization.github.io/manhwa-studio/renders/' + name + '.mp4';
      out.videoUrl = 'https://raw.githubusercontent.com/' + REPO + '/main/renders/' + name + '.mp4?t=' + Date.now();
    } else {
      out.error = 'video_missing';
    }
  }
  return json(out, 200, cors);
}
