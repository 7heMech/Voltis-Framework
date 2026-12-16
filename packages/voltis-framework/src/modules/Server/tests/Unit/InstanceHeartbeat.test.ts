import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock, Instant } from "#voltis/modules/DateTime/main";
import { InstanceHeartbeat } from "#voltis/modules/Server/Instance/InstanceHeartbeat";

/**
 * `InstanceHeartbeat` judges the heartbeat a detached process writes into
 * its status file: how old it is, and whether it is recent enough to
 * prove the pid beside it is still the process that wrote it. The stop
 * engines let a fresh heartbeat vouch for a SIGKILL, so a heartbeat that
 * is too old, too far in the future or unreadable must never vouch.
 *
 * The framework clock is frozen at {@link NOW_ISO} for every case, so
 * every age is exact to the millisecond.
 */

const NOW_ISO = "2026-11-12T10:00:00.000Z";
const NOW_EPOCH_MS = Date.parse(NOW_ISO);

/** The window the queue's stop engine uses: three missed 10 s beats plus slack. */
const FRESHNESS_WINDOW_MS = 40_000;

const NUL = String.fromCodePoint(0x0000);

/** The ISO timestamp `ageMs` before the frozen now, negative for one after it. */
function isoAgedBy(ageMs: number): string
{
    return new Date(NOW_EPOCH_MS - ageMs).toISOString();
}

beforeEach(() =>
{
    Clock.freeze(Instant.fromIso(NOW_ISO));
});

afterEach(() =>
{
    Clock.restore();
});

describe("InstanceHeartbeat.ageMsOf — the age of a timestamp on the framework clock", () =>
{
    test("a timestamp 30 s in the past is exactly 30,000 ms old, read from the framework clock rather than the system's", () =>
    {
        expect(InstanceHeartbeat.ageMsOf("2026-11-12T09:59:30.000Z")).toBe(30_000);
    });

    test("the timestamp's own instant is what counts, whatever offset it was written in", () =>
    {
        // 10:59:30 at UTC+1 is 09:59:30 UTC.
        expect(InstanceHeartbeat.ageMsOf("2026-11-12T10:59:30.000+01:00")).toBe(30_000);
        expect(InstanceHeartbeat.ageMsOf("2026-11-12T09:59:30Z")).toBe(30_000);
    });

    test("a timestamp at the frozen now is 0 ms old", () =>
    {
        expect(InstanceHeartbeat.ageMsOf(NOW_ISO)).toBe(0);
    });

    test("a timestamp in the future has a negative age, never clamped to zero, so callers can tell a moved clock from a fresh beat", () =>
    {
        expect(InstanceHeartbeat.ageMsOf("2026-11-12T10:00:05.250Z")).toBe(-5_250);
    });

    test("the latest instant a timestamp can name still parses, its age a large negative number rather than a failure", () =>
    {
        // +275760-09-13T00:00:00Z is 8.64e15 epoch milliseconds, the end of a JavaScript date's range.
        expect(InstanceHeartbeat.ageMsOf("+275760-09-13T00:00:00.000Z")).toBe(NOW_EPOCH_MS - 8_640_000_000_000_000);
    });

    const unparseableTimestamps: ReadonlyArray<readonly [description: string, timestamp: string]> = [
        ["an empty string", ""],
        ["plain words", "not-a-timestamp"],
        ["a local time with no offset, which names no instant", "2026-11-12T09:59:30.000"],
        ["a date with no time", "2026-11-12"],
        ["a calendar date that does not exist", "2026-02-30T00:00:00.000Z"],
        ["hour 24", "2026-11-12T24:00:00.000Z"],
        ["a leap second", "2026-11-12T23:59:60.000Z"],
        ["one millisecond past the latest instant a timestamp can name", "+275760-09-13T00:00:00.001Z"],
        ["epoch milliseconds written as a string", "1762941570000"],
        ["a comma as the decimal separator", "2026-11-12T09:59:30,000Z"],
        ["a trailing newline, as a hand edit leaves", "2026-11-12T09:59:30.000Z\n"],
        ["a trailing NUL", `2026-11-12T09:59:30.000Z${NUL}`],
        ["an escape sequence in front", "\x1B[2J2026-11-12T09:59:30.000Z"],
    ];

    for (const [description, timestamp] of unparseableTimestamps)
    {
        test(`${description} has no age: null, never a number a caller could compare`, () =>
        {
            expect(InstanceHeartbeat.ageMsOf(timestamp)).toBeNull();
        });
    }
});

describe("InstanceHeartbeat.isFresh — within the window on either side of now", () =>
{
    test("a heartbeat exactly the window old is fresh: the window is inclusive", () =>
    {
        expect(InstanceHeartbeat.isFresh(isoAgedBy(FRESHNESS_WINDOW_MS), FRESHNESS_WINDOW_MS)).toBe(true);
    });

    test("a heartbeat one millisecond older than the window is stale", () =>
    {
        expect(InstanceHeartbeat.isFresh(isoAgedBy(FRESHNESS_WINDOW_MS + 1), FRESHNESS_WINDOW_MS)).toBe(false);
    });

    test("a heartbeat exactly the window ahead of now is fresh: a clock stepped back by no more than the window still vouches", () =>
    {
        expect(InstanceHeartbeat.isFresh(isoAgedBy(-FRESHNESS_WINDOW_MS), FRESHNESS_WINDOW_MS)).toBe(true);
    });

    test("a heartbeat one millisecond further ahead than the window is not fresh, so a future-dated file never vouches for a pid forever", () =>
    {
        // Regression class: a one-sided check (age <= window) passes every
        // negative age, so a heartbeat dated far in the future would let a
        // stale status file vouch for a recycled pid.
        expect(InstanceHeartbeat.isFresh(isoAgedBy(-(FRESHNESS_WINDOW_MS + 1)), FRESHNESS_WINDOW_MS)).toBe(false);
        expect(InstanceHeartbeat.isFresh("+275760-09-13T00:00:00.000Z", FRESHNESS_WINDOW_MS)).toBe(false);
    });

    test("a heartbeat written at the frozen now is fresh", () =>
    {
        expect(InstanceHeartbeat.isFresh(NOW_ISO, FRESHNESS_WINDOW_MS)).toBe(true);
    });

    test("an unparseable heartbeat is never fresh, even with an unbounded window, since a time it cannot read proves nothing", () =>
    {
        expect(InstanceHeartbeat.isFresh("not-a-timestamp", FRESHNESS_WINDOW_MS)).toBe(false);
        expect(InstanceHeartbeat.isFresh("not-a-timestamp", Number.POSITIVE_INFINITY)).toBe(false);
    });

    test("a zero window vouches only for a heartbeat at exactly now", () =>
    {
        expect(InstanceHeartbeat.isFresh(NOW_ISO, 0)).toBe(true);
        expect(InstanceHeartbeat.isFresh(isoAgedBy(1), 0)).toBe(false);
        expect(InstanceHeartbeat.isFresh(isoAgedBy(-1), 0)).toBe(false);
    });

    test("a window that is NaN or negative vouches for nothing, not even a heartbeat at exactly now", () =>
    {
        expect(InstanceHeartbeat.isFresh(NOW_ISO, Number.NaN)).toBe(false);
        expect(InstanceHeartbeat.isFresh(NOW_ISO, -1)).toBe(false);
    });
});
