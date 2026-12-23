# Existing Dashboard API Inventory

Source reviewed: `index.js`, `routes/workspaces-routes.js`, and `dashboard/app.js` on `feature/freebuff-adaptation`.

This inventory is a migration aid. It is not a claim that the routes have been ported.

## Existing Express route groups

| Area | Existing endpoints / behavior | Worker migration notes |
|---|---|---|
| Dashboard and health | `/`, `/health`, `/api/dashboard`, `/api/events` | Static asset binding, Worker health route, D1-backed dashboard summary; replace in-process SSE with polling or a separately validated realtime option. |
| Generation | `/generate`, `/api/storyboard`, job read/cancel/resume/script approval | Convert long work into persisted jobs; Worker only validates/enqueues. Runner performs media work. |
| Workspaces | `/api/workspaces/*` | D1 tenant/channel model and explicit workspace authorization. Current manager persists registry and per-workspace files locally. |
| Content and scenes | `/api/content/:id`, scene edit/reorder/regenerate/rebuild/narration, provenance | D1 metadata plus R2 object keys; generation actions become jobs. |
| Shorts | propose/edit/render/approve/asset routes | Rendering must execute on the runner; store final output in R2. |
| Review and publishing | approve/reject/retry, schedule, publish-now, publish | Preserve hard manual approval. YouTube OAuth and upload must be validated separately; default visibility must remain private. |
| Ideas and channel setup | ideas CRUD/generate, profile, settings, recipes | Suitable early D1-backed CRUD slice; AI generation still requires a verified no-cost provider. |
| Analytics and learning | analytics, outcomes, retention, recommendations, experiments | Later migration phase; avoid porting the full schema before a first usable slice. |
| Engagement | comment sync, draft replies, reply approval | Requires YouTube OAuth and explicit approval for posting replies. |
| Opportunities and ingestion | URL ingest, opportunity scan/approve/dismiss | External research/provider dependencies must be reviewed individually. |
| Localization and export | localizations, captions/dubbing, review archive, export pack | File/archive generation belongs on the runner; R2 stores final outputs. |
| Readiness and automation | readiness checks, automation toggle, operator start/pause/resume | Replace in-process schedulers and Maps with persisted state and scheduled/queued jobs. |

## Important frontend coupling

The current dashboard JavaScript calls many endpoints directly and expects the existing response shapes. A Worker that only serves `dashboard/index.html` will not make the application usable. The frontend and Worker API must be migrated together, or a clearly scoped first-release dashboard must hide unsupported features.

The dashboard currently opens an `EventSource` connection to `/api/events`. Cloudflare Worker execution is request-scoped; the current in-memory `SSEHub` cannot be carried over as-is. The first release should use bounded polling unless a separately tested realtime service is approved.

## Recommended first vertical slice

Keep the first Freebuff milestone narrow and genuinely testable:

1. Secure dashboard access and channel/workspace isolation.
2. D1-backed channel settings and idea backlog.
3. Create a generation job and show its persisted status.
4. Runner claims a job, reports progress, and returns a final R2 object key.
5. Dashboard previews the final asset and records review state.
6. Publishing remains disabled until YouTube OAuth, private upload behavior, and approval enforcement pass dedicated tests.

Do not expose unsupported buttons as if they work. Other current dashboard features should remain hidden or explicitly marked unavailable until their Worker implementations are complete.

## Verified implementation blockers

- `database/db.js` is approximately 3,000 lines and contains SQLite-specific schema and query methods.
- `utils/channel-workspace-manager.js` writes workspace registry, database, and credential files to local directories.
- `utils/credential-manager.js` reads/writes local credential and token JSON files.
- `utils/ffmpeg.js` invokes FFmpeg/FFprobe with `child_process.execFile`.
- `index.js` defines a large Express API and relies on `AsyncLocalStorage` to scope requests to a workspace.
- The frontend expects many of these routes and an SSE event stream.

These blockers require an intentional control-plane/runner split; they cannot be solved by changing the start command or adding a basic `wrangler.toml`.
