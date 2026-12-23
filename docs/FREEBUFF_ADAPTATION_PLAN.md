# Freebuff Adaptation: Architecture and Migration Plan

Status: discovery complete; implementation not yet deployed.

Target branch: `feature/freebuff-adaptation`
Upstream baseline: `master`

## 1. Verified constraints in the current codebase

The current application is a Node.js/Express monolith. Its entry point is `index.js`, which serves the dashboard, mounts a large API surface, initializes channel workspaces, and starts an HTTP listener.

The current runtime depends on capabilities that are not available in a Cloudflare Worker:

- `sqlite3` native Node addon and a local SQLite database file (`database/db.js`).
- Node filesystem APIs for credentials, workspace registries, media, generated files, exports, and logs.
- `child_process.execFile` to invoke FFmpeg/FFprobe (`utils/ffmpeg.js`).
- Express routers and middleware, including workspace-scoped request context and Server-Sent Events.
- Long-running generation workflows that expect local writable directories and in-process job state.

The dashboard is a static HTML/CSS/JavaScript client, but it calls a substantial API surface (including workspaces, jobs, content/scenes, Shorts, analytics, publishing, localization, and events). Serving the existing dashboard files alone on Workers would therefore produce a non-functional dashboard.

## 2. Target architecture

### Freebuff / Cloudflare control plane

- Static dashboard assets served by a Worker.
- Worker-native HTTP API; no Express server or Node server process.
- D1 for structured application state and job metadata.
- R2 for final media and any explicitly retained user assets.
- Worker secrets for server-side credentials only. No provider secrets in browser code.
- Authentication and authorization on every mutating route.
- Human approval remains mandatory before YouTube publishing.
- Uploads default to private; public publishing requires an explicit user action.

### Separate media runner

FFmpeg and provider SDK work must run outside the Worker request lifecycle. The runner is a short-lived job, not a permanent daemon.

A public GitHub Actions runner may be evaluated as a no-cost, ephemeral runner. The proposed pull model is:
1. A scheduled workflow starts on a bounded cadence.
2. The runner authenticates to the Worker API and claims one queued job.
3. It downloads only the inputs needed for that job.
4. It runs the required media processing in the ephemeral workspace.
5. It uploads the final artifact to R2 through a short-lived upload authorization.
6. It reports job completion/failure; temporary files are discarded with the runner.

This is a candidate design, not yet validated end-to-end. Queue latency, GitHub Actions scheduling/concurrency limits, job duration, R2 transfer, and YouTube OAuth must be tested before relying on it.

## 3. Data migration approach

Do not attempt a mechanical conversion of the entire SQLite schema in one step.

1. Inventory the dashboard API and identify the minimum vertical slice needed for a usable first release.
2. Design D1 migrations for users/auth, channels/workspaces, ideas, generation jobs, review state, and media metadata.
3. Port the selected API routes to Worker handlers with explicit input validation and authorization.
4. Keep media bytes in R2; keep only metadata and object keys in D1.
5. Migrate remaining feature areas only when their Worker equivalents and tests are ready.

The existing `database/db.js` contains a large application schema and many SQLite-specific query methods. It is not safe to replace it with a superficial D1 wrapper: SQL dialect differences, transactions, row handling, and concurrency semantics must be handled deliberately.

## 4. Security and cost guardrails

- No paid provider is enabled by default.
- No credit card, billing activation, or paid-plan dependency is part of this migration.
- If a genuinely free quota is unavailable or exhausted, the job must stop cleanly; do not silently fall back to a paid provider.
- Never put YouTube OAuth tokens, AI keys, or runner credentials in dashboard JavaScript, repository files, logs, or generated artifacts.
- Do not expose D1/R2 credentials to the browser.
- Do not auto-publish. Keep manual approval as a hard gate.
- No Telegram dependency; the web dashboard is the primary control surface.
- Do not run sample-video generation as part of this adaptation.

## 5. Work sequence

### Phase A — discovery (completed)
- Created an isolated feature branch.
- Confirmed the Express entry point, SQLite/native dependency, local filesystem usage, FFmpeg subprocess dependency, workspace router, and dashboard API coupling.

### Phase B — API and data contract inventory
- Enumerate dashboard API calls and map each to existing Express handlers.
- Select the smallest usable first-release workflow.
- Define D1 schema and Worker route contracts.
- Define runner claim/heartbeat/completion contracts and strict job limits.

### Phase C — vertical-slice implementation
- Add Worker configuration and static asset serving.
- Implement D1 migrations and authenticated channel/job/review endpoints.
- Adapt the dashboard to the supported Worker API contract.
- Add an ephemeral runner workflow only after its security and quota model is validated.

### Phase D — verification
- Run static checks and focused tests.
- Test authentication, channel isolation, job retries, quota exhaustion, approval gates, and private upload behavior.
- Validate a real end-to-end media job only after the user explicitly authorizes any required external account connection.
- No deployment until separately approved.

## 6. Explicit non-goals

This branch does not alter `master`, deploy any service, connect external accounts, create secrets, enable billing, publish videos, or generate sample videos.
