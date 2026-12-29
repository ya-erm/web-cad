# WebCAD assistant

WebCAD obtains a single-use ticket at `GET /auth/session?assistant=chat` with the current account in `X-WebCAD-User`. The signed ticket has 60 seconds to reach the VM. POST /session consumes it once and returns a random 15-minute session kept in memory on both sides. The client shares concurrent exchanges and refreshes on expiry. Account changes drop the token and request logout. Grants invalidate affected sessions. Each operation checks the current role. Directory and grant calls require their own fresh owner ticket, bound to the target for grants. The VM does not receive WebCAD cookies.

## Deployment

1. Install dependencies with `npm ci`, `npm ci --prefix cloud/api --ignore-scripts` and `npm ci --prefix assistant --ignore-scripts`. Run `node scripts/build-assistant.mjs`. In a private VM installation directory place `compose.yaml`, `Caddyfile.fragment`, `install-proxy.py`, the generated `temp/assistant-release/app` directory and a `geometry` directory containing the generated `site`, `assistant/geometry.mjs` and `assistant/node_modules/playwright-core` under `node_modules`. Only the geometry files need to be readable by pwuser. Create private `data`, `private` and `deploy` directories.
2. Create `private/config.json` with mode 0600 containing `ASSISTANT_OWNER` (verified WebCAD UUID) and `ASSISTANT_SECRET` (at least 32 random bytes encoded as base64url). For the first deployment, add `--assistant-config private/config.json` to the [Cloud API staging command](../cloud/api/README.md). Later releases inherit those settings. Validate the candidate before moving the live tag. The secret belongs only to the cloud handler and VM service.
3. Use the private `webcad-assistant` bucket with anonymous read, listing and config access disabled. Provision a separate service account with read and write access limited to that bucket. Place its static access key response (fields `access_key.key_id` and `secret`) in `private/storage.json` with permissions 0600. For initial migration follow the procedure below before starting the assistant. Check `codex login status` on the host. Compose mounts only the executable and login file from the CLI installation. Start with `docker compose up -d`. After changing the CLI or renewing authentication, recreate the assistant container.
4. The installer targets the existing VM's Caddy configuration. Run it once from the installation directory. It validates the candidate, backs up the original and reloads Caddy. Check that an unsigned POST to [access](https://vm.ya-erm.ru/webcad-ai/access) with the WebCAD Origin receives 401. Without the correct Origin the result is 403.
5. Run `npm test -- assistant` from the project. Check an authorized browser with a disposable document. Confirm a proposed change, undo it and verify a stale proposal cannot be applied.

## Migration and recovery

The authoritative state is a single committed manifest in Object Storage (`live/head.json`) referencing immutable compressed chunks of SQLite and the activity log. It also holds grants and current UTC usage. Only modified blocks are uploaded. A conditional write publishes the new generation before the client receives success. A storage conflict or ambiguous failure terminates the process and Compose restores the current generation. Run one writer. Keep the old VM stopped when replacing it.

Run these commands from the installation directory. The verification process needs no local database. It restores in a fresh container and checks page hashes, the database digest and SQLite integrity. Compare the digest and aggregate counts with the migration report before serving traffic.

```sh
docker compose stop assistant
# First migration from the old installation only. Back up the stopped data directory first.
docker run --rm -v "$PWD/private/storage.json:/run/storage.json:ro" -v "$PWD/app:/app:ro" -v "$PWD/data:/data:ro" node:22-alpine node /app/cloud.mjs migrate
# Repeatable on a replacement machine. Never run migrate on recovery.
docker run --rm -v "$PWD/private/storage.json:/run/storage.json:ro" -v "$PWD/app:/app:ro" node:22-alpine node /app/cloud.mjs verify
docker compose up -d
```

On a replacement host rebuild the same release, restore owner and signing configuration from the Cloud API deployment, reissue the bucket key, authenticate the CLI and configure the proxy. Start with an empty private data directory. A missing or invalid manifest blocks startup. Restore is independent of the previous VM. Rotate credentials if the old host was lost.

## Operation

The server acknowledges a job only after committing the message, document snapshot, selection and optional attachment. A worker runs up to four model iterations at medium effort with 180 seconds per call. A separate network-isolated Chromium container runs read-only inspections and validates proposals with WebCAD. It has no CLI, cloud credentials or editor cookies. Browser-only operations require review in the editor. Restart resumes queued and interrupted work, including saved model output awaiting validation. An interrupted model invocation without saved output may be charged again.

Codex uses its built-in live web search for explicit requests and missing public specifications. The prompt asks for public search terms only and treats retrieved pages as untrusted. This is model guidance, not a query filter. Shell tools stay disabled and the geometry worker remains network-isolated. Standalone HTTPS source lines in assistant replies open in a separate tab without a referrer.

The worker drops job input at completion. History uses a stable address (account, original document, original workspace, thread). A list request with `allDocuments: true` returns chat summaries across the authenticated account. Each job records its own target document and workspace. Existing jobs default to the original address. An exclusive claim checks that target and a digest of tabs, units and any sketch draft before execution. The browser keeps a claim receipt to retry acknowledgment without reapplying. An unresolved claim on a lost device requires checking the actual model before recovery. External file and library operations can have partial side effects.

Text jobs resume an explicit CLI thread by chat address and target (account, document and workspace). The private cloud checkpoint includes the compressed transcript and cumulative usage baseline. Each invocation restores only that transcript into an isolated temporary CLI home. The host sessions directory is never mounted. A missing or oversized transcript (over 8 MiB) or a new chat starts fresh with recent messages. An image turn uses a temporary copy of the last text session. Its image is never checkpointed in the CLI transcript. The next text turn resumes that text session with the latest WebCAD messages. Chat deletion drops all its transcripts. Per-call usage subtracts the previous CLI totals for that thread only. The optional activity project_id is a SHA-256 hash of the namespaced document ID, independent of chat, title and workspace.

Owner statistics at `#/assistant-admin` expose metadata and error categories. Activity logging also retains the private `data/codex-activity.jsonl` for Codex Activity. Each new event can include a single-line `title` from `context.document` (up to 120 Unicode characters). Missing names and recognizable IDs or credentials are omitted. Never use the chat title as a fallback because it is derived from the first prompt. The default dashboard and activity log exclude chat content and model snapshots. A separate POST /admin with action review requires a fresh owner ticket and reads a page of up to 20 messages by account and job ID or chat anchor. It includes saved display previews and per-call timing and outcomes for new tasks. No job inputs, executable plans, CLI transcripts or credentials are returned. Older browser-local chats are imported when opened. Deleting a chat removes its messages, previews and jobs. Historical quotas are separate from chat deletion.

The activity field `model` comes from the current CLI turn metadata in the disposable home. On resume the restored prefix is excluded. Image and legacy calls discard the temporary rollout after logging. If the CLI exits before reporting a model, the field is omitted. The service does not pin a model or infer one from previous calls. Existing events are left unchanged.

In the dashboard, opening a task starts at its request. Opening a chat starts at the latest messages. Scroll up or down to load adjacent messages without replacing the ones already displayed. A loading message appears at the top or bottom of the transcript while the request is in progress. Click the backdrop or press Escape to close the topmost dialog.

To stop the feature, stop the assistant container. The WebCAD editor works independently. Restore the previous Cloud API version by moving the live tag back if needed. Keep the private configuration and access list for rollback.
