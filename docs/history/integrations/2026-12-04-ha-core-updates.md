# HA Core runtime updates

## Implemented

- Pinned the Hub image's bundled Home Assistant Core to `2026.11.2`. The Updates screen checks upstream Core releases against the running runtime and presents Core separately from the integration catalog.
- Stages the offered exact Core version in an isolated persistent virtual environment using the candidate Core's package constraints and the Hub's supported integration requirements. It validates Core metadata and required config-flow imports before activation.
- Uses a durable TypeORM operation and atomic active-runtime pointer. The Hub gates new runtime flows, waits for in-flight worker calls and rejects updates while setup flows or HACS runtime mutations are active. “Update all” excludes Core.
- Restarts the HA worker with existing config and encrypted credentials, checks the candidate version and previously loaded entries, and restores/verifies the previous runtime when candidate verification fails. Interrupted staging is marked and its inactive partial environment is pruned; active and rollback runtimes are retained.
- Displays installed/offered versions and operation phase in Updates. The explicit install action requires an admin session and progress continues to be queryable after client reconnect.

## Checks

- PASS — `pnpm --filter @haus/kitsune typecheck`
- PASS — `pnpm --filter @haus/kitsune build`
- PASS — `pnpm --filter @haus/ha typecheck`
- PASS — `pnpm --filter @haus/ha build`
- PASS — `pnpm --filter @haus/desktop typecheck`
- PASS — `pnpm --filter @haus/hub exec tsc -p tsconfig.build.json --noEmit`
- PASS — `pnpm architecture:check` (751 source files)
- PASS — targeted `pnpm exec prettier --check` for P58 TypeScript and architecture documentation
- PASS — Python AST syntax parse for `worker.py`, `overlay.py`, and `requirements.py`
- PASS — `git diff --check`
- FAIL — `pnpm --filter @haus/hub typecheck` reports the existing `sourceLabel`-missing fixture in `apps/hub/test/runtime/migration.test.ts:76`; production Hub TypeScript build check passes.
- NOT RUN — automated tests, per the active coding-session instruction not to add or run tests unless requested.
- NOT RUN — full Hub container build; its Dockerfile verification stages execute test suites. A local native SWC signature issue also blocked the earlier Hub application build.
- NOT VERIFIED — real staged Core installation, configured-entry verification, rollback/recovery on a disposable Hub, and Hub image rollout. No live Hub was updated for P58.

P58 remains `[~]` until isolated runtime lifecycle verification and a separately authorized Hub rollout are complete.
