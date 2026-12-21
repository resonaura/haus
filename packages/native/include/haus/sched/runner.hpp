/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Portable host bounded async worker runner for haus_hub_t + haus_exec_t (Wave 2D Slice B).
 * Executes blocking LAN/HAP/Matter/Tuya/ESPHome protocol I/O on a strictly bounded worker pool
 * WITHOUT holding the hub state mutex across network I/O. Provides immediate wakeup on admission
 * and immediate slot replenishment on completion (no 1-second polling tick dependency).
 */

#pragma once

#include "haus/runtime/scenes.hpp"
#include "haus/sched/exec.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

namespace haus::sched {

class HostRunner {
public:
    using ClockFn = std::function<std::uint64_t()>;

    HostRunner(haus_hub_t &hub, std::mutex &hubMutex, std::uint8_t workers = HAUS_EXEC_DEFAULT_WORKERS,
               ClockFn clock = {})
        : mHub(hub), mMutex(hubMutex), mWorkerCount(workers != 0U ? workers : HAUS_EXEC_DEFAULT_WORKERS),
          mClock(clock ? std::move(clock) : defaultNowMs) {}

    ~HostRunner() { stop(); }

    HostRunner(const HostRunner &) = delete;
    HostRunner &operator=(const HostRunner &) = delete;

    void start() {
        std::lock_guard<std::mutex> lk(mMutex);
        if (mRunning) return;
        mStop.store(false, std::memory_order_release);
        mRunning = true;
        mHub.on_exec_wake = &HostRunner::onWakeStatic;
        mHub.exec_wake_ctx = this;
        mHub.on_event_wake = &HostRunner::onWakeStatic;
        mHub.event_wake_ctx = this;
        mHub.exec_wait_fn = &HostRunner::onWaitStatic;
        mHub.exec_wait_ctx = this;
        mHub.io_unlock_fn = &HostRunner::onUnlockStatic;
        mHub.io_lock_fn = &HostRunner::onLockStatic;
        mHub.io_lock_ctx = this;
        mWorkers.reserve(mWorkerCount);
        for (std::uint8_t i = 0U; i < mWorkerCount; ++i) {
            mWorkers.emplace_back([this] { workerLoop(); });
        }
    }

    void stop() {
        {
            std::lock_guard<std::mutex> lk(mMutex);
            if (!mRunning) return;
            mStop.store(true, std::memory_order_release);
            mHub.on_exec_wake = nullptr;
            mHub.exec_wake_ctx = nullptr;
            mHub.on_event_wake = nullptr;
            mHub.event_wake_ctx = nullptr;
            mHub.exec_wait_fn = nullptr;
            mHub.exec_wait_ctx = nullptr;
            mHub.io_unlock_fn = nullptr;
            mHub.io_lock_fn = nullptr;
            mHub.io_lock_ctx = nullptr;
            mRunning = false;
        }
        mWorkCv.notify_all();
        mDoneCv.notify_all();
        for (auto &t : mWorkers) {
            if (t.joinable()) t.join();
        }
        mWorkers.clear();
    }

    void wake() { mWorkCv.notify_all(); }

    /** Enqueues a confirmed device-state event under brief lock and wakes immediate dispatch. */
    bool pushStateEvent(const haus_state_event_t &ev) {
        std::lock_guard<std::mutex> lk(mMutex);
        return haus_hub_enqueue_state_event(&mHub, &ev);
    }

    /** Waits unlocked until all currently outstanding actions and queued events settle. */
    bool waitIdle(std::uint32_t timeoutMs) {
        std::unique_lock<std::mutex> lk(mMutex);
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
        while (!mStop.load(std::memory_order_acquire) &&
               ((mHub.exec != nullptr && mHub.exec->stats.outstanding > 0U) ||
                (mHub.event_ring != nullptr && mHub.event_ring->count > 0U))) {
            if (mDoneCv.wait_until(lk, deadline) == std::cv_status::timeout) return false;
        }
        return (mHub.exec == nullptr || mHub.exec->stats.outstanding == 0U) &&
               (mHub.event_ring == nullptr || mHub.event_ring->count == 0U);
    }

    /** Submits a command under brief lock and returns immediately (async mode). */
    haus_action_state_t submitAsync(const haus_hub_cmd_req_t &req, std::uint64_t *outId,
                                    haus_action_reason_t *outReason) {
        std::lock_guard<std::mutex> lk(mMutex);
        return haus_hub_action_submit(&mHub, &req, mClock(), outId, outReason);
    }

    /** Waits without holding the hub lock until `actionId` reaches any terminal state or timeout. */
    bool waitAction(std::uint64_t actionId, std::uint32_t timeoutMs, haus_action_t &outSnap) {
        std::unique_lock<std::mutex> lk(mMutex);
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
        for (;;) {
            if (mHub.exec != nullptr && haus_exec_find(mHub.exec, actionId, &outSnap)) {
                const auto st = static_cast<haus_action_state_t>(outSnap.state);
                if (st != HAUS_ACT_QUEUED && st != HAUS_ACT_ACCEPTED && st != HAUS_ACT_EXECUTING) return true;
            } else {
                return false;
            }
            if (mStop.load(std::memory_order_acquire)) return false;
            if (mDoneCv.wait_until(lk, deadline) == std::cv_status::timeout) {
                (void)haus_exec_expire_sweep(mHub.exec, mClock());
                if (haus_exec_find(mHub.exec, actionId, &outSnap)) {
                    const auto st = static_cast<haus_action_state_t>(outSnap.state);
                    return st != HAUS_ACT_QUEUED && st != HAUS_ACT_ACCEPTED && st != HAUS_ACT_EXECUTING;
                }
                return false;
            }
        }
    }

    /** Submits a command and waits unlocked for bounded completion (compatible synchronous API path). */
    bool submitAndWait(const haus_hub_cmd_req_t &req, std::uint32_t waitMs, haus_action_t &outSnap,
                       haus_action_reason_t &outRejectReason) {
        std::uint64_t aid = 0U;
        outRejectReason = HAUS_ACT_REASON_NONE;
        const haus_action_state_t st = submitAsync(req, &aid, &outRejectReason);
        if (st != HAUS_ACT_QUEUED || aid == 0U) return false;
        return waitAction(aid, waitMs != 0U ? waitMs : 10000U, outSnap);
    }

    /** Submits all scene members concurrently and waits unlocked for every accepted member to settle. */
    std::size_t activateSceneParallel(std::uint32_t sceneId, std::uint32_t actorId, std::uint32_t waitMs,
                                      std::size_t &outSucceeded, std::size_t &outFailed) {
        outSucceeded = 0U;
        outFailed = 0U;
        std::uint64_t ids[HAUS_MAX_SCENE_ACTIONS]{};
        std::size_t count = 0U;
        {
            std::lock_guard<std::mutex> lk(mMutex);
            haus_action_reason_t error{};
            auto *r = hub_detail::startScene(mHub, sceneId, actorId, mClock(), nullptr, error);
            if (!r) return 0;
            outFailed = r->count - r->admitted;
            for (unsigned i = 0; i < r->count; ++i)
                if (r->members[i].id) ids[count++] = r->members[i].id;
        }
        const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(waitMs);
        for (std::size_t i = 0U; i < count; ++i) {
            haus_action_t snap{};
            const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(end - std::chrono::steady_clock::now());
            if (waitAction(ids[i], left.count() > 0 ? static_cast<std::uint32_t>(left.count()) : 0U, snap) &&
                (snap.state == HAUS_ACT_ACKNOWLEDGED || snap.state == HAUS_ACT_CONFIRMED)) {
                ++outSucceeded;
            } else {
                ++outFailed;
            }
        }
        return count;
    }

    std::uint64_t nowMs() const { return mClock(); }

private:
    static std::uint64_t defaultNowMs() {
        using namespace std::chrono;
        return static_cast<std::uint64_t>(duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count());
    }

    static void onWakeStatic(void *ctx) {
        if (ctx != nullptr) static_cast<HostRunner *>(ctx)->mWorkCv.notify_all();
    }

    static void onUnlockStatic(void *ctx) {
        if (ctx != nullptr) static_cast<HostRunner *>(ctx)->mMutex.unlock();
    }
    static void onLockStatic(void *ctx) {
        if (ctx != nullptr) static_cast<HostRunner *>(ctx)->mMutex.lock();
    }

    static bool onWaitStatic(void *ctx, std::uint64_t actionId, std::uint32_t timeoutMs) {
        if (ctx == nullptr) return false;
        return static_cast<HostRunner *>(ctx)->waitActionWhileHoldingLock(actionId, timeoutMs);
    }

    /** Caller holds mMutex on entry and still holds mMutex on return; mMutex is released while waiting. */
    bool waitActionWhileHoldingLock(std::uint64_t actionId, std::uint32_t timeoutMs) {
        std::unique_lock<std::mutex> lk(mMutex, std::adopt_lock);
        const auto deadline =
            std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs != 0U ? timeoutMs : 10000U);
        bool done = false;
        for (;;) {
            haus_action_t snap{};
            if (mHub.exec != nullptr && haus_exec_find(mHub.exec, actionId, &snap)) {
                const auto st = static_cast<haus_action_state_t>(snap.state);
                if (st != HAUS_ACT_QUEUED && st != HAUS_ACT_ACCEPTED && st != HAUS_ACT_EXECUTING) {
                    done = true;
                    break;
                }
            } else {
                break;
            }
            if (mStop.load(std::memory_order_acquire)) break;
            if (mDoneCv.wait_until(lk, deadline) == std::cv_status::timeout) {
                (void)haus_exec_expire_sweep(mHub.exec, mClock());
                if (haus_exec_find(mHub.exec, actionId, &snap)) {
                    const auto st = static_cast<haus_action_state_t>(snap.state);
                    done = (st != HAUS_ACT_QUEUED && st != HAUS_ACT_ACCEPTED && st != HAUS_ACT_EXECUTING);
                }
                break;
            }
        }
        lk.release();
        return done;
    }

    void workerLoop() {
        for (;;) {
            haus_exec_dispatch_t job{};
            haus_hub_io_target_t target{};
            bool claimed = false;
            {
                std::unique_lock<std::mutex> lk(mMutex);
                for (;;) {
                    if (mStop.load(std::memory_order_acquire)) return;
                    const std::uint64_t now = mClock();
                    if (mHub.event_ring != nullptr &&
                        (mHub.event_ring->count > 0U || mHub.event_ring->overflow_dev_count > 0U ||
                         mHub.event_ring->overflow_all_devices || mHub.event_ring->overflow_matter)) {
                        (void)haus_hub_drain_events(&mHub, now);
                        mDoneCv.notify_all();
                    }
                    if (haus_hub_exec_claim(&mHub, now, &job, &target)) {
                        claimed = true;
                        break;
                    }
                    // Wake promptly when retries/backoffs or new admissions arrive; zero busy spin.
                    mWorkCv.wait_for(lk, std::chrono::milliseconds(15));
                }
            }
            if (!claimed) continue;

            // Phase 2: 100% UNLOCKED protocol network I/O!
            const auto t0 = std::chrono::steady_clock::now();
            haus_hub_io_result_t res{};
            res.started_ms = mClock();
            haus_hub_exec_run_unlocked(&job, &target, &res);
            haus_hub_exec_zeroize_target(&target);
            const auto dt = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0);
            res.rtt_ms = static_cast<std::uint32_t>(dt.count() < 0 ? 0 : dt.count());

            // Phase 3: brief lock to commit result, replenish slot immediately, and notify waiters!
            bool moreReady = false;
            {
                std::lock_guard<std::mutex> lk(mMutex);
                (void)haus_hub_exec_commit(&mHub, &job, &res, mClock());
                moreReady = mHub.exec != nullptr && mHub.exec->stats.queued > 0U;
            }
            mDoneCv.notify_all();
            if (moreReady) mWorkCv.notify_one();
        }
    }

    haus_hub_t &mHub;
    std::mutex &mMutex;
    std::uint8_t mWorkerCount;
    ClockFn mClock;
    std::atomic<bool> mStop{false};
    bool mRunning = false;
    std::condition_variable mWorkCv;
    std::condition_variable mDoneCv;
    std::vector<std::thread> mWorkers;
};

} // namespace haus::sched
