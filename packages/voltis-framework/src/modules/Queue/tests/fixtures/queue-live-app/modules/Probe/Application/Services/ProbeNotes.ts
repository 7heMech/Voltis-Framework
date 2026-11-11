import { appendFileSync } from "node:fs";

import { Clock } from "@voltis/modules/DateTime/Clock";

/**
 * How the fixture's jobs tell a spawning test what they did: each appends
 * one JSON line to a file the test names in the job's payload, so a test
 * reads every attempt's story whichever worker process ran it, through
 * `QueueLiveApp.notesIn()`.
 */
export class ProbeNotes
{
    private static readonly BLOCK_AT_SHUTDOWN_KEY: symbol = Symbol.for("voltis.queueLiveApp.blockAtShutdownFile");

    public static write(noteFile: string, entry: Readonly<Record<string, unknown>>): void
    {
        appendFileSync(noteFile, `${JSON.stringify({ pid: process.pid, at: Clock.now().toEpochMilliseconds(), ...entry })}\n`, "utf-8");
    }

    /** CPU work with no `await`, so the main thread does nothing else for `durationMs`. */
    public static spin(durationMs: number): void
    {
        const endAt = performance.now() + durationMs;

        while (performance.now() < endAt)
        {
            // Keeps the thread busy.
        }
    }

    public static spinForever(): never
    {
        while (true)
        {
            // Blocks the main thread for ever.
        }
    }

    /** Asks the module's `shutdown()` to block the thread, noting it in `noteFile`. */
    public static requestBlockAtShutdown(noteFile: string): void
    {
        (globalThis as Record<symbol, unknown>)[ProbeNotes.BLOCK_AT_SHUTDOWN_KEY] = noteFile;
    }

    public static blockAtShutdownFile(): string | null
    {
        const noteFile = (globalThis as Record<symbol, unknown>)[ProbeNotes.BLOCK_AT_SHUTDOWN_KEY];

        return typeof noteFile === "string" ? noteFile : null;
    }
}
