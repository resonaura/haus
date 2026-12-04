# Home Assistant runtime integration repair

## Root cause

Both authorized Hubs ran Home Assistant Core `2026.11.2`, while their cached executable component overlay came from catalog release `2026.12.0`. The overlay prepended newer integration modules to the older runtime's component path. Those modules imported symbols absent from the installed Core/helpers, producing import errors and broken config flows that surfaced as integration runtime failures.

The HA flow worker also had a 60-second cold-start limit. Measured imports on the Pi-class Hub exceeded it, so the worker was terminated during startup. Separately, the Hub bridge replaced every missing HA entry reason with `ha_runtime_unavailable`, incorrectly making ordinary unloaded entries look like a dead runtime.

## Changes and rollout

- Executable component overlays now load only when their directory's semantic HA version matches the installed `homeassistant` package version. A mismatch logs a warning and leaves installed Core component paths untouched. The metadata/catalog can still advance independently.
- Raised the HA flow worker cold-start timeout to 120 seconds.
- Preserve HA's actual entry reason, including an absent reason, rather than synthesizing `ha_runtime_unavailable`.
- Locally, renamed the Updates API item to `HA Integration Catalog`, categorized it as an integration, and state explicitly that it does not update HA Core. This copy change was not deployed because the local Hub build is blocked by the SWC binding issue below.
- Deployed the focused changes to Miku (standby) and Pi (primary), with per-Hub backups `deploy-20261204-103129-miku` and `deploy-20261204-103129-pi`. Both passed deployment checksum, `node --check`, Python compile and Hub health checks. Miku returned healthy in 53.2 seconds; Pi in 80.9 seconds.

## Observed state

- Before the fix, both Hubs reported installed HA `2026.11.2` and had the `2026.12.0` component overlay cached.
- After deployment, the Pi log records that the incompatible `2026.12.0` overlay is ignored and installed integration sources are used. The latest observed Pi HA worker count was one, with no subsequent component import tracebacks or cold-start-unavailable warning in the checked log window.
- Final read-only deployment status: both targets report `running=true`, `restarts=0` since deploy, and `health=OK`.
- The last settled entry snapshot before the final error-reporting change showed 38 of 41 entries loaded, two not loaded, and one in setup retry. This snapshot was not repeated after the final restart; those individual integrations remain unverified after that change. No physical device commands were issued.

## Update boundary

`catalog:ha-integrations` checks and downloads the integration compatibility catalog and component overlay. It does not install a new Home Assistant Core runtime. The runtime is installed into `/opt/ha-venv` while building the Haus Hub image (`apps/hub/Dockerfile`, `HA_VERSION`); when `HA_VERSION` is unset, the build installs the then-current PyPI release. The current app has no user-facing, durable Hub image/runtime updater. As a result, a new catalog can expose newer setup metadata while integrations that require newer executable Core code remain unavailable until a compatible Haus Hub release is installed. A supported user-facing HA Core update path, including a pinned runtime version per Hub release, remains open as P58.

## Checks

- PASS — `pnpm --filter @haus/kitsune build` and `pnpm --filter @haus/kitsune typecheck`.
- PASS — `uv run --no-sync ruff check packages/kitsune/src/ha-flow/overlay.py tests/ha/overlay_test.py` and `uv run --no-sync ruff format --check packages/kitsune/src/ha-flow/overlay.py tests/ha/overlay_test.py`.
- PASS — `uv run --no-sync python -m py_compile packages/kitsune/src/ha-flow/overlay.py packages/kitsune/src/ha-flow/shims.py`.
- PASS — `pnpm exec tsc --noEmit -p apps/hub/tsconfig.build.json`.
- PASS — `git diff --check`.
- PASS — `pnpm deploy:hubs -- --config .local/deploy-hubs.json --target miku,pi --status` (both running, zero post-deploy restarts, healthy).
- NOT RUN — automated tests, because the active coding-session instruction prohibited running tests unless explicitly requested. A focused overlay test file was added at `tests/ha/overlay_test.py`.
- FAIL — the broader Ruff format check including `shims.py` reports two pre-existing formatting differences at lines 141 and 295; the targeted overlay and test files pass. A broader Ruff lint check on `shims.py` also reports the pre-existing E402/I001 import-order findings caused by its established import setup.
- FAIL — `pnpm --filter @haus/hub build` could not load the local SWC native binding because its code signature did not match the embedded Node process. The deployment therefore used the generated Hub JS artifact patched to match the reviewed TypeScript source; the artifact is ignored build output.
- FAIL — full `pnpm --filter @haus/hub typecheck` still reports the pre-existing missing `sourceLabel` fixture field at `apps/hub/test/runtime/migration.test.ts:76`. The production Hub tsconfig passed.
- NOT VERIFIED — a fresh full integration-entry snapshot after the last Hub restart; latest observed entry counts above predate the final reason-reporting change.
