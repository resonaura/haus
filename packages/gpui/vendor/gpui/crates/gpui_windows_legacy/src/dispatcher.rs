/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::cmp::Reverse;
use std::collections::{BinaryHeap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread::{self, JoinHandle, ThreadId};
use std::time::{Duration, Instant};

use gpui::{
    PlatformDispatcher, Priority, PriorityQueueReceiver, PriorityQueueSender, RunnableVariant,
    TimerResolutionGuard,
};
use parking_lot::{Condvar, Mutex};

struct WorkerPoolState {
    high: VecDeque<RunnableVariant>,
    medium: VecDeque<RunnableVariant>,
    low: VecDeque<RunnableVariant>,
    closed: bool,
}

impl WorkerPoolState {
    fn pop_highest(&mut self) -> Option<RunnableVariant> {
        self.high
            .pop_front()
            .or_else(|| self.medium.pop_front())
            .or_else(|| self.low.pop_front())
    }
}

struct WorkerPool {
    state: Mutex<WorkerPoolState>,
    condvar: Condvar,
}

impl WorkerPool {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(WorkerPoolState {
                high: VecDeque::new(),
                medium: VecDeque::new(),
                low: VecDeque::new(),
                closed: false,
            }),
            condvar: Condvar::new(),
        })
    }

    fn push(&self, priority: Priority, runnable: RunnableVariant) {
        let mut state = self.state.lock();
        if state.closed {
            return;
        }
        match priority {
            Priority::RealtimeAudio => {
                panic!("RealtimeAudio priority should use spawn_realtime, not dispatch");
            }
            Priority::High => state.high.push_back(runnable),
            Priority::Medium => state.medium.push_back(runnable),
            Priority::Low => state.low.push_back(runnable),
        }
        self.condvar.notify_one();
    }

    fn close(&self) {
        let mut state = self.state.lock();
        state.closed = true;
        self.condvar.notify_all();
    }
}

struct TimerEntry {
    deadline: Instant,
    seq: u64,
    runnable: RunnableVariant,
}

impl PartialEq for TimerEntry {
    fn eq(&self, other: &Self) -> bool {
        self.deadline == other.deadline && self.seq == other.seq
    }
}

impl Eq for TimerEntry {}

impl PartialOrd for TimerEntry {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for TimerEntry {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.deadline
            .cmp(&other.deadline)
            .then_with(|| self.seq.cmp(&other.seq))
    }
}

struct TimerState {
    heap: BinaryHeap<Reverse<TimerEntry>>,
    closed: bool,
}

struct TimerWheel {
    state: Mutex<TimerState>,
    condvar: Condvar,
    next_seq: AtomicU64,
}

impl TimerWheel {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(TimerState {
                heap: BinaryHeap::new(),
                closed: false,
            }),
            condvar: Condvar::new(),
            next_seq: AtomicU64::new(0),
        })
    }

    fn schedule(&self, duration: Duration, runnable: RunnableVariant) {
        let deadline = Instant::now() + duration;
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let mut state = self.state.lock();
        if state.closed {
            return;
        }
        state.heap.push(Reverse(TimerEntry {
            deadline,
            seq,
            runnable,
        }));
        self.condvar.notify_one();
    }

    fn close(&self) {
        let mut state = self.state.lock();
        state.closed = true;
        self.condvar.notify_all();
    }
}

/// Windows NT 5.1+ compatible [`PlatformDispatcher`] using a bounded Rust worker thread pool
/// and dedicated timer thread (avoiding Vista+ `CreateThreadpoolWork`/`CreateThreadpoolTimer`).
pub struct LegacyDispatcher {
    main_thread_id: ThreadId,
    main_sender: PriorityQueueSender<RunnableVariant>,
    pub(crate) wake_posted: AtomicBool,
    wake_main: Box<dyn Fn() + Send + Sync>,
    worker_pool: Arc<WorkerPool>,
    timer_wheel: Arc<TimerWheel>,
    threads: Mutex<Vec<JoinHandle<()>>>,
}

impl LegacyDispatcher {
    pub fn new(
        main_sender: PriorityQueueSender<RunnableVariant>,
        wake_main: Box<dyn Fn() + Send + Sync>,
    ) -> Self {
        let main_thread_id = thread::current().id();
        let worker_pool = WorkerPool::new();
        let timer_wheel = TimerWheel::new();

        let worker_count = if cfg!(feature = "target-win95") {
            thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1)
                .clamp(1, 2)
        } else {
            thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(2)
                .clamp(2, 8)
        };

        let mut threads = Vec::with_capacity(worker_count + 1);
        for index in 0..worker_count {
            let pool = worker_pool.clone();
            if let Ok(handle) = thread::Builder::new()
                .name(format!("gpui-legacy-worker-{index}"))
                .spawn(move || worker_loop(pool))
            {
                threads.push(handle);
            }
        }

        {
            let wheel = timer_wheel.clone();
            let pool = worker_pool.clone();
            if let Ok(handle) = thread::Builder::new()
                .name("gpui-legacy-timer".to_string())
                .spawn(move || timer_loop(wheel, pool))
            {
                threads.push(handle);
            }
        }

        Self {
            main_thread_id,
            main_sender,
            wake_posted: AtomicBool::new(false),
            wake_main,
            worker_pool,
            timer_wheel,
            threads: Mutex::new(threads),
        }
    }

    #[inline(always)]
    pub(crate) fn execute_runnable(runnable: RunnableVariant) {
        let location = runnable.metadata().location;
        let spawned = runnable.metadata().spawned;
        gpui::profiler::update_running_task(spawned, location);
        runnable.run();
        gpui::profiler::save_task_timing();
    }

    /// Drains foreground tasks up to `budget`. Returns `true` if more tasks remain queued.
    pub fn drain_main_thread_tasks(
        &self,
        receiver: &mut PriorityQueueReceiver<RunnableVariant>,
        budget: Duration,
    ) -> bool {
        let start = Instant::now();
        loop {
            loop {
                if start.elapsed() >= budget {
                    return true;
                }
                match receiver.try_pop() {
                    Ok(Some(runnable)) => Self::execute_runnable(runnable),
                    _ => break,
                }
            }

            // Race-free wakeup handshake: clear wake flag, then re-check queue.
            self.wake_posted.store(false, Ordering::Release);
            match receiver.try_pop() {
                Ok(Some(runnable)) => {
                    self.wake_posted.store(true, Ordering::Release);
                    Self::execute_runnable(runnable);
                }
                _ => return false,
            }
        }
    }

    pub fn shutdown(&self) {
        self.worker_pool.close();
        self.timer_wheel.close();
        let current = thread::current().id();
        let handles = std::mem::take(&mut *self.threads.lock());
        for handle in handles {
            if handle.thread().id() != current {
                let _ = handle.join();
            }
        }
    }
}

impl Drop for LegacyDispatcher {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn worker_loop(pool: Arc<WorkerPool>) {
    loop {
        let runnable = {
            let mut state = pool.state.lock();
            loop {
                if let Some(task) = state.pop_highest() {
                    break Some(task);
                }
                if state.closed {
                    break None;
                }
                pool.condvar.wait(&mut state);
            }
        };

        match runnable {
            Some(task) => LegacyDispatcher::execute_runnable(task),
            None => break,
        }
    }
}

fn timer_loop(wheel: Arc<TimerWheel>, pool: Arc<WorkerPool>) {
    loop {
        let due_task = {
            let mut state = wheel.state.lock();
            loop {
                if state.closed {
                    break None;
                }
                let Some(next) = state.heap.peek() else {
                    wheel.condvar.wait(&mut state);
                    continue;
                };
                let now = Instant::now();
                if next.0.deadline <= now {
                    break state.heap.pop().map(|entry| entry.0.runnable);
                }
                let wait_duration = next.0.deadline.saturating_duration_since(now);
                wheel.condvar.wait_for(&mut state, wait_duration);
            }
        };

        match due_task {
            Some(runnable) => pool.push(Priority::Medium, runnable),
            None => break,
        }
    }
}

#[cfg(target_os = "windows")]
mod timer_resolution {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};

    static REF_COUNT: AtomicUsize = AtomicUsize::new(0);

    pub fn acquire() {
        if REF_COUNT.fetch_add(1, Ordering::AcqRel) == 0 {
            unsafe {
                timeBeginPeriod(1);
            }
        }
    }

    pub fn release() {
        if REF_COUNT.fetch_sub(1, Ordering::AcqRel) == 1 {
            unsafe {
                timeEndPeriod(1);
            }
        }
    }
}

impl PlatformDispatcher for LegacyDispatcher {
    fn is_main_thread(&self) -> bool {
        thread::current().id() == self.main_thread_id
    }

    fn dispatch(&self, runnable: RunnableVariant, priority: Priority) {
        self.worker_pool.push(priority, runnable);
    }

    fn dispatch_on_main_thread(&self, runnable: RunnableVariant, priority: Priority) {
        match self.main_sender.send(priority, runnable) {
            Ok(_) => {
                if !self.wake_posted.swap(true, Ordering::AcqRel) {
                    (self.wake_main)();
                }
            }
            Err(runnable) => {
                // Runnable may contain a !Send future; during shutdown do not drop on background thread.
                std::mem::forget(runnable);
            }
        }
    }

    fn dispatch_after(&self, duration: Duration, runnable: RunnableVariant) {
        self.timer_wheel.schedule(duration, runnable);
    }

    fn spawn_realtime(&self, f: Box<dyn FnOnce() + Send>) {
        let _ = thread::Builder::new()
            .name("gpui-legacy-realtime".to_string())
            .spawn(move || {
                #[cfg(target_os = "windows")]
                unsafe {
                    use windows::Win32::System::Threading::{
                        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL,
                    };
                    let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
                }
                f();
            });
    }

    fn increase_timer_resolution(&self) -> TimerResolutionGuard {
        #[cfg(target_os = "windows")]
        {
            timer_resolution::acquire();
            gpui_util::defer(Box::new(|| {
                timer_resolution::release();
            }))
        }
        #[cfg(not(target_os = "windows"))]
        {
            gpui_util::defer(Box::new(|| {}))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{BackgroundExecutor, ForegroundExecutor};
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn dispatcher_runs_background_timer_and_main_thread_tasks() {
        let (sender, mut receiver) = PriorityQueueReceiver::new();
        let wake_count = Arc::new(AtomicUsize::new(0));
        let wake_counter = wake_count.clone();
        let dispatcher = Arc::new(LegacyDispatcher::new(
            sender,
            Box::new(move || {
                wake_counter.fetch_add(1, Ordering::SeqCst);
            }),
        ));

        assert!(dispatcher.is_main_thread());

        let bg = BackgroundExecutor::new(dispatcher.clone());
        let fg = ForegroundExecutor::new(dispatcher.clone());

        let bg_done = Arc::new(AtomicUsize::new(0));
        let bg_flag = bg_done.clone();
        let bg_task = bg.spawn(async move {
            bg_flag.fetch_add(1, Ordering::SeqCst);
            42usize
        });

        let timer_task = bg.spawn({
            let bg = bg.clone();
            async move {
                bg.timer(Duration::from_millis(15)).await;
                99usize
            }
        });

        let fg_done = Arc::new(AtomicUsize::new(0));
        let fg_flag = fg_done.clone();
        let _fg_task = fg.spawn(async move {
            fg_flag.fetch_add(1, Ordering::SeqCst);
        });

        assert!(wake_count.load(Ordering::SeqCst) >= 1);
        let more = dispatcher.drain_main_thread_tasks(&mut receiver, Duration::from_millis(50));
        assert!(!more);
        assert_eq!(fg_done.load(Ordering::SeqCst), 1);

        assert_eq!(futures::executor::block_on(bg_task), 42);
        assert_eq!(bg_done.load(Ordering::SeqCst), 1);
        assert_eq!(futures::executor::block_on(timer_task), 99);
    }
}
