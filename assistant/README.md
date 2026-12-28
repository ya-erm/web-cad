# WebCAD assistant

The browser exchanges its existing WebCAD session for a one-minute, single-use ticket at `GET /auth/session?assistant=access|chat|admin|grant`. It supplies the account ID in `X-WebCAD-User`. For a grant, the cloud handler verifies the target against the same directory as the admin list (up to 500 profiles) and signs its ID. Each chat or history request consumes a new chat ticket. Other tickets are specific to one operation. It does not receive WebCAD cookies or cloud tokens.

## Deployment

1. On the VM create a private installation directory with `app`, `data`, `private` and `deploy`. Keep it outside source control. Put `compose.yaml`, `Caddyfile.fragment` and `install-proxy.py` in the root, and `server.mjs`, `history.mjs`, `docs/agent-api.md` (as `app/agent-api.md`), `codex.mjs` and `answer.json` in `app`.
2. Create `private/config.json` with mode 0600 containing `ASSISTANT_OWNER` (verified WebCAD UUID) and `ASSISTANT_SECRET` (at least 32 random bytes encoded as base64url). For the first deployment, add `--assistant-config private/config.json` to the [Cloud API staging command](../cloud/api/README.md). Later releases inherit those settings. Validate the candidate before moving the live tag. The secret belongs only to the cloud handler and VM service.
3. The supplied Compose configuration targets the VM with the existing Caddy proxy network. Check `codex login status` on the host. The CLI executable and ChatGPT login file are mounted read-only, without the user's CLI config or other home files. Use `docker compose up -d` in the installation directory. After replacing the CLI binary or login file, run `docker compose up -d --force-recreate assistant` to remount them. If the CLI needs to refresh its login, do so on the host.
4. The installer targets the existing VM's Caddy configuration. Run it once from the installation directory. It validates the candidate, backs up the original and reloads Caddy. Check that an unsigned POST to [access](https://vm.ya-erm.ru/webcad-ai/access) with the WebCAD Origin receives 401. Without the correct Origin the result is 403.
5. Run `npm test -- assistant` from the project. Check an authorized browser with a disposable document. Confirm a proposed change, undo it and verify a stale proposal cannot be applied.

## Operation

Codex Activity reads the private append-only `data/codex-activity.jsonl`. Each CLI invocation contributes a random ID, start/end Unix milliseconds, outcome and available token counters from `turn.completed`. A missing usage record means unknown consumption. No conversation, project or account identifiers are written. Telemetry failures do not fail a response.

The service processes one Codex call at a time with a 180 second deadline. CLI sessions are ephemeral with shell, browser, apps, search, memories and subagents disabled. The browser can feed read-only Agent API queries or build failures back to the CLI for up to three follow-up calls. Each call counts toward daily limits, including cancelled and failed runs. The owner is the only user enabled initially. All enabled users consume the configured account's allowance.

Keep the entire data directory private. Permissions and daily counters live in `data/state.json`. Node's built-in SQLite stores conversation text, labels and deletion markers in `data/state.json.sqlite` by verified account, document and workspace. The previews table holds display-only snapshots (including JPEG thumbnails) for decision notes. They are excluded from the model prompt and deleted with their messages. User attachments only pass through temporary memory-backed storage. An older browser's local conversations are imported upon first opening each workspace and removed locally after acknowledgment. Back up the database consistently with SQLite or stop the service before copying it.

To stop the feature, stop the assistant container. The WebCAD editor works independently. Restore the previous Cloud API version by moving the live tag back if needed. Keep the private configuration and access list for rollback.
