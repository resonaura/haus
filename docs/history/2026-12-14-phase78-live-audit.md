# Phase 78 §10.1 / §38 — read-only process audit of the live Haus Hub host

Date: 2026-12-14. Method: key-only SSH in BatchMode, read-only commands (`ps`, `/proc/<pid>/{status,
cmdline,cgroup,smaps_rollup,fd}`, `docker ps`, `docker stats --no-stream`). Nothing was restarted,
killed, reconfigured, migrated or written. Command lines were redacted on the host before display
(arguments containing `=`, secrets-like words or long tokens replaced); no environment was read.
The host address is deliberately not recorded here.

Status: **LIVE_DEVICE_VERIFIED** (read-only observation of one point in time; not a benchmark).

## Host

| Fact            | Observed                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| Hardware        | x86_64, 4 cores, 15.9 GiB RAM — **not a Raspberry Pi** (no device-tree model)                                   |
| Kernel          | Linux 7.0.0-44-generic                                                                                          |
| Load average    | 7.6 / 6.8 / 7.8 (shared with many unrelated services: media, photos, DB, AI)                                    |
| Haus containers | `haus-worker` and `haus-web-port80` (image `haus-hub:20261205-activity3`), `haus-postgres` (postgres:17-alpine) |
| Container usage | `haus-worker` 1.635 GiB, 127 % CPU; `haus-postgres` 387 MiB; `haus-web-port80` 10 MiB                           |

## The "MainThread" process is the Haus Hub, not HA Core

The earlier observation (a `MainThread` process with ~700 MB RSS and ~30 % CPU, assumed to be HA
Core or Kitsune) is **refuted**. Node.js names its main thread `MainThread`; the process is:

| PID role     | Executable            | Command (redacted)          | RSS / PSS                                      | Threads | FDs | CPU  |
| ------------ | --------------------- | --------------------------- | ---------------------------------------------- | ------- | --- | ---- |
| tini (PID 1) | `/usr/bin/tini`       | `tini -- node dist/main.js` | 1.2 MB / 0.2 MB                                | 1       | 3   | 0    |
| Haus Hub     | `/usr/local/bin/node` | `node dist/main.js`         | 770 MB / 764 MB (745 MB anonymous, HWM 841 MB) | 11      | 66  | 18 % |

Both run in the `haus-worker` container cgroup (`system.slice/docker-<id>.scope`).

## Children of the Hub process

| Child                | Count | PSS each            | CPU              | Notes                                                                                                 |
| -------------------- | ----- | ------------------- | ---------------- | ----------------------------------------------------------------------------------------------------- |
| `ffmpeg`             | 8     | ~57 MB (one 149 MB) | 2–5 % (one 63 %) | camera streaming/recording via `@haus/media`                                                          |
| `haus-camera-media`  | 1     | 73 MB               | 1.4 %            | native camera media engine, 23 threads                                                                |
| `haus-vision-worker` | 1     | not sampled         | —                | camera AI                                                                                             |
| `haus-icon-worker`   | 1     | 17 MB               | 0 %              | `--threads 2`                                                                                         |
| `python` (Kitsune)   | 2     | 256 MB and 152 MB   | **0 %**          | both `@haus/kitsune` `dist/ha-flow/worker.py` with the same config and deps directories, up ~2.6 days |

Total PSS of the Hub process tree: **≈ 1.65 GB** (1,654,525 kB). The Hub's own Node heap
accounts for ~46 %, camera media (ffmpeg + engine + vision) for most of the rest, and the two idle
Kitsune HA-flow workers for ~408 MB (~25 %).

## Consequences for Phase 78

1. Resource comparisons with Home Assistant must count the whole tree (Node + ffmpeg + native
   media workers + Kitsune Python), and must not attribute the Node `MainThread` to HA (§10, §59).
2. §10.2: two Kitsune HA-flow workers with identical configuration sat idle (0 % CPU) for days
   while holding ~408 MB. This is the concrete target for lazy start and safe idle shutdown of
   flow-only workers (workers that only serve config flows hold no persistent subscriptions).
3. §9: on this host the camera/NVR domain (8 ffmpeg processes) dominates CPU; runtime profiles that
   do not initialise camera infrastructure matter for Hubs without cameras, and Nano/Mini must
   never receive these workloads (§51, §23.3).
4. The Hub's own anonymous memory (745 MB) is the target for §8 measurements; the native core must
   be measured against this whole-process figure, not against a micro-benchmark alone.
