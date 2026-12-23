const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

const JOB_TYPES = new Set(["research", "script", "video", "shorts", "localize", "metadata"]);
const MAX_BODY_BYTES = 32 * 1024;
const JOB_LEASE_MINUTES = 15;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...headers }
  });
}

function errorResponse(status, code, message) {
  return json({ success: false, error: { code, message } }, status);
}

function nowIso() {
  return new Date().toISOString();
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (a[i % (a.length || 1)] || 0) ^ (b[i % (b.length || 1)] || 0);
  }
  return diff === 0;
}

async function readJson(request) {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    const error = new Error("Request body is too large.");
    error.status = 413;
    throw error;
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    throw error;
  }
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function bearerToken(request) {
  const value = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(value);
  return match ? match[1].trim() : "";
}

function requireDashboardAuth(request, env) {
  if (!env.DASHBOARD_API_TOKEN) {
    return errorResponse(503, "AUTH_NOT_CONFIGURED", "Dashboard authentication is not configured yet.");
  }
  if (!constantTimeEqual(bearerToken(request), env.DASHBOARD_API_TOKEN)) {
    return errorResponse(401, "UNAUTHORIZED", "A valid dashboard access token is required.");
  }
  return null;
}

function requireRunnerAuth(request, env) {
  if (!env.RUNNER_TOKEN) {
    return errorResponse(503, "RUNNER_NOT_CONFIGURED", "Runner authentication is not configured yet.");
  }
  if (!constantTimeEqual(bearerToken(request), env.RUNNER_TOKEN)) {
    return errorResponse(401, "UNAUTHORIZED", "A valid runner token is required.");
  }
  return null;
}

function validJobInput(body) {
  const channelId = cleanText(body?.channelId, 80);
  const type = cleanText(body?.type, 24);
  const title = cleanText(body?.title, 240);
  if (!channelId || !JOB_TYPES.has(type) || !title) return null;
  const payload = body?.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
    ? body.payload
    : {};
  return { channelId, type, title, payload };
}

async function recordJobEvent(db, jobId, eventType, detail = {}) {
  await db.prepare(
    "INSERT INTO job_events (id, job_id, event_type, detail_json, created_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), jobId, eventType, JSON.stringify(detail), nowIso()).run();
}

async function handleDashboard(request, env, url) {
  const authError = requireDashboardAuth(request, env);
  if (authError) return authError;

  const path = url.pathname;
  const method = request.method;

  if (path === "/api/v1/status" && method === "GET") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM channels WHERE status = 'active'").first();
    return json({ success: true, service: "youtube-automation-agent-control", channels: row?.count || 0 });
  }

  if (path === "/api/v1/channels" && method === "GET") {
    const result = await env.DB.prepare(
      "SELECT id, name, language_code AS languageCode, youtube_channel_id AS youtubeChannelId, status, created_at AS createdAt FROM channels WHERE status != 'archived' ORDER BY created_at"
    ).all();
    return json({ success: true, channels: result.results || [] });
  }

  if (path === "/api/v1/channels" && method === "POST") {
    const body = await readJson(request);
    const name = cleanText(body.name, 120);
    const languageCode = cleanText(body.languageCode || "en", 12);
    if (!name || !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(languageCode)) {
      return errorResponse(400, "INVALID_CHANNEL", "A channel name and valid language code are required.");
    }
    const id = crypto.randomUUID();
    const now = nowIso();
    await env.DB.prepare(
      "INSERT INTO channels (id, name, language_code, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)"
    ).bind(id, name, languageCode, now, now).run();
    return json({ success: true, channel: { id, name, languageCode, status: "active", createdAt: now } }, 201);
  }

  if (path === "/api/v1/ideas" && method === "GET") {
    const channelId = cleanText(url.searchParams.get("channelId"), 80);
    if (!channelId) return errorResponse(400, "CHANNEL_REQUIRED", "channelId is required.");
    const result = await env.DB.prepare(
      "SELECT id, channel_id AS channelId, title, description, status, created_at AS createdAt FROM ideas WHERE channel_id = ? ORDER BY created_at DESC LIMIT 100"
    ).bind(channelId).all();
    return json({ success: true, ideas: result.results || [] });
  }

  if (path === "/api/v1/ideas" && method === "POST") {
    const body = await readJson(request);
    const channelId = cleanText(body.channelId, 80);
    const title = cleanText(body.title, 240);
    const description = cleanText(body.description, 4000);
    if (!channelId || !title) return errorResponse(400, "INVALID_IDEA", "channelId and title are required.");
    const channel = await env.DB.prepare("SELECT id FROM channels WHERE id = ? AND status = 'active'").bind(channelId).first();
    if (!channel) return errorResponse(404, "CHANNEL_NOT_FOUND", "The selected channel does not exist.");
    const id = crypto.randomUUID();
    const now = nowIso();
    await env.DB.prepare(
      "INSERT INTO ideas (id, channel_id, title, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'backlog', ?, ?)"
    ).bind(id, channelId, title, description, now, now).run();
    return json({ success: true, idea: { id, channelId, title, description, status: "backlog", createdAt: now } }, 201);
  }

  if (path === "/api/v1/jobs" && method === "POST") {
    const body = await readJson(request);
    const input = validJobInput(body);
    if (!input) return errorResponse(400, "INVALID_JOB", "channelId, title and a supported job type are required.");
    const channel = await env.DB.prepare("SELECT id FROM channels WHERE id = ? AND status = 'active'").bind(input.channelId).first();
    if (!channel) return errorResponse(404, "CHANNEL_NOT_FOUND", "The selected channel does not exist.");
    const id = crypto.randomUUID();
    const now = nowIso();
    const payload = JSON.stringify({ title: input.title, ...input.payload });
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, channel_id, job_type, payload_json, status, attempts, max_attempts, approval_required, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', 0, 2, 1, ?, ?)"
    ).bind(id, input.channelId, input.type, payload, now, now).run();
    await recordJobEvent(env.DB, id, "queued", { type: input.type });
    return json({ success: true, job: { id, channelId: input.channelId, type: input.type, title: input.title, status: "queued", approvalRequired: true, createdAt: now } }, 202);
  }

  if (path === "/api/v1/jobs" && method === "GET") {
    const channelId = cleanText(url.searchParams.get("channelId"), 80);
    if (!channelId) return errorResponse(400, "CHANNEL_REQUIRED", "channelId is required.");
    const result = await env.DB.prepare(
      "SELECT id, channel_id AS channelId, job_type AS type, payload_json AS payload, status, attempts, created_at AS createdAt, updated_at AS updatedAt, error_code AS errorCode FROM generation_jobs WHERE channel_id = ? ORDER BY created_at DESC LIMIT 100"
    ).bind(channelId).all();
    return json({ success: true, jobs: result.results || [] });
  }

  const jobMatch = /^\/api\/v1\/jobs\/([a-f0-9-]+)$/.exec(path);
  if (jobMatch && method === "GET") {
    const job = await env.DB.prepare(
      "SELECT id, channel_id AS channelId, job_type AS type, payload_json AS payload, status, attempts, result_json AS result, error_code AS errorCode, approval_required AS approvalRequired, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt FROM generation_jobs WHERE id = ?"
    ).bind(jobMatch[1]).first();
    if (!job) return errorResponse(404, "JOB_NOT_FOUND", "Job not found.");
    return json({ success: true, job });
  }

  return errorResponse(404, "NOT_FOUND", "API route not found.");
}

async function handleRunner(request, env, url) {
  const authError = requireRunnerAuth(request, env);
  if (authError) return authError;
  if (request.method !== "POST") return errorResponse(405, "METHOD_NOT_ALLOWED", "POST is required.");

  if (url.pathname === "/internal/v1/jobs/claim") {
    const body = await readJson(request);
    const runnerId = cleanText(body.runnerId, 100);
    if (!runnerId) return errorResponse(400, "RUNNER_ID_REQUIRED", "runnerId is required.");
    const now = nowIso();
    const lease = new Date(Date.now() + JOB_LEASE_MINUTES * 60 * 1000).toISOString();
    const job = await env.DB.prepare(
      "UPDATE generation_jobs SET status = 'running', runner_id = ?, attempts = attempts + 1, lease_expires_at = ?, started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = (SELECT id FROM generation_jobs WHERE attempts < max_attempts AND (status = 'queued' OR (status = 'running' AND lease_expires_at < ?)) ORDER BY created_at LIMIT 1) RETURNING id, channel_id AS channelId, job_type AS type, payload_json AS payload, attempts, max_attempts AS maxAttempts"
    ).bind(runnerId, lease, now, now, now).first();
    if (!job) return json({ success: true, job: null });
    await recordJobEvent(env.DB, job.id, "claimed", { runnerId, attempts: job.attempts });
    return json({ success: true, job });
  }

  const match = /^\/internal\/v1\/jobs\/([a-f0-9-]+)\/(heartbeat|complete|fail)$/.exec(url.pathname);
  if (!match) return errorResponse(404, "NOT_FOUND", "Runner route not found.");
  const [, jobId, action] = match;
  const body = await readJson(request);
  const runnerId = cleanText(body.runnerId, 100);
  if (!runnerId) return errorResponse(400, "RUNNER_ID_REQUIRED", "runnerId is required.");
  const current = await env.DB.prepare(
    "SELECT id, status, runner_id AS runnerId FROM generation_jobs WHERE id = ?"
  ).bind(jobId).first();
  if (!current) return errorResponse(404, "JOB_NOT_FOUND", "Job not found.");
  if (current.status !== "running" || current.runnerId !== runnerId) {
    return errorResponse(409, "JOB_LEASE_LOST", "This runner no longer owns the job lease.");
  }
  const now = nowIso();

  if (action === "heartbeat") {
    const lease = new Date(Date.now() + JOB_LEASE_MINUTES * 60 * 1000).toISOString();
    await env.DB.prepare("UPDATE generation_jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND runner_id = ? AND status = 'running'")
      .bind(lease, now, jobId, runnerId).run();
    return json({ success: true, leaseExpiresAt: lease });
  }

  if (action === "complete") {
    const result = body.result && typeof body.result === "object" && !Array.isArray(body.result) ? body.result : {};
    const outputKey = cleanText(result.outputKey, 500);
    await env.DB.prepare(
      "UPDATE generation_jobs SET status = 'succeeded', result_json = ?, lease_expires_at = NULL, updated_at = ?, completed_at = ?, runner_id = NULL WHERE id = ? AND runner_id = ? AND status = 'running'"
    ).bind(JSON.stringify({ ...result, outputKey: outputKey || null, approvalRequired: true }), now, now, jobId, runnerId).run();
    await recordJobEvent(env.DB, jobId, "completed", { outputKey: outputKey || null, approvalRequired: true });
    return json({ success: true, status: "succeeded", approvalRequired: true });
  }

  const errorCode = cleanText(body.errorCode || "RUNNER_FAILED", 80);
  await env.DB.prepare(
    "UPDATE generation_jobs SET status = 'failed', error_code = ?, lease_expires_at = NULL, updated_at = ?, completed_at = ?, runner_id = NULL WHERE id = ? AND runner_id = ? AND status = 'running'"
  ).bind(errorCode, now, now, jobId, runnerId).run();
  await recordJobEvent(env.DB, jobId, "failed", { errorCode });
  return json({ success: true, status: "failed", errorCode });
}

export async function fetchHandler(request, env) {
  const url = new URL(request.url);
  try {
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ success: true, service: "youtube-automation-agent-control", status: "ok" });
    }
    if (url.pathname.startsWith("/internal/")) return await handleRunner(request, env, url);
    if (url.pathname.startsWith("/api/")) return await handleDashboard(request, env, url);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return errorResponse(404, "NOT_FOUND", "Not found.");
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    if (status >= 500) console.error("Worker request failed", { message: error?.message || "Unknown error" });
    return errorResponse(status, status === 500 ? "INTERNAL_ERROR" : "BAD_REQUEST",
      status === 500 ? "The request could not be completed." : error.message);
  }
}

export default {
  fetch: fetchHandler
};

export {
  constantTimeEqual,
  validJobInput,
  readJson
};
