import type { MessagePort } from "node:worker_threads";

import type { LeaseRenewer } from "#voltis/modules/Queue/Drivers/LeaseRenewer";

/** A timer a lease thread armed, which it cancels when it no longer needs it. */
export type LeaseThreadTimer = {
    cancel(): void;
};

/**
 * The clock and timers a lease thread runs on: the system's, on a worker's
 * thread, or ones a test advances by hand.
 */
export type LeaseThreadTimers = {
    /** The time now, in milliseconds, for measuring how long the main thread has not answered. */
    readonly now: () => number;

    /** Calls `onTick` every `intervalMs` until the timer is cancelled. */
    readonly repeat: (intervalMs: number, onTick: () => void) => LeaseThreadTimer;

    /** Calls `onDue` once `delayMs` has passed, however long, unless the timer is cancelled first. */
    readonly once: (delayMs: number, onDue: () => void) => LeaseThreadTimer;
};

/**
 * What a lease thread does to its process when the main thread is blocked
 * past a deadline: it writes one line to stderr, then kills the process. A
 * test records both rather than lose its runner.
 */
export type LeaseThreadProcessControl = {
    /** Writes the line that comes just before a kill, straight to stderr. */
    readonly writeLastLine: (line: string) => void;

    /** Kills the process the thread runs in, at once. */
    readonly killProcess: () => void;
};

/** What a lease thread runs with. */
export type LeaseThreadDependencies = {
    /** How long a lease lasts: the thread renews it every third of this. */
    readonly leaseMs: number;

    /**
     * How long the main thread may stay blocked before the thread kills
     * the process: past a deadline, or without answering while the worker
     * exits (`worker.blockedThreadGrace`). A free main thread moves on from
     * a stretch by its deadline, since each stretch ends on a timer of the
     * main thread's own or gives up between its tries, so a main thread
     * still in the stretch at the end of this is blocked, or waiting on a
     * database statement that has hung, and either way the process is
     * killed.
     */
    readonly blockedThreadGraceMs: number;

    /** The port the thread hears its worker's main thread on, and reports to. */
    readonly port: MessagePort;

    readonly renewer: LeaseRenewer;
    readonly timers: LeaseThreadTimers;
    readonly processControl: LeaseThreadProcessControl;
};
