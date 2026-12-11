import { describe, expect, test } from "bun:test";

import { QueueLiveApp } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * How long a live queue case waits before it starts its workers, so none
 * of them runs across the turn of the hour, when every worker's timer
 * queues the framework's hourly prunes. A wait that ended before the
 * turn would let a prune in among a case's jobs; a wait for a case that
 * starts well clear of the turn would slow the tier for nothing.
 */

/** 09:00:00.000 UTC on 2026-11-26, a turn of the hour. */
const TURN_OF_THE_HOUR_MS: number = Date.UTC(2026, 10, 26, 9, 0, 0, 0);

const ONE_SECOND_MS: number = 1_000;

describe("QueueLiveApp.millisecondsToWaitForTheHourTurn()", () =>
{
    test("a case that starts half an hour from the turn does not wait", () =>
    {
        expect(QueueLiveApp.millisecondsToWaitForTheHourTurn(TURN_OF_THE_HOUR_MS - 30 * 60 * ONE_SECOND_MS)).toBe(0);
    });

    test("a case that starts on the turn itself has the whole hour ahead of it, so it does not wait", () =>
    {
        expect(QueueLiveApp.millisecondsToWaitForTheHourTurn(TURN_OF_THE_HOUR_MS)).toBe(0);
    });

    test("a case that starts exactly the margin before the turn does not wait, and one that starts a millisecond later does", () =>
    {
        const atTheMargin = TURN_OF_THE_HOUR_MS - QueueLiveApp.HOUR_TURN_MARGIN_MS;

        expect(QueueLiveApp.millisecondsToWaitForTheHourTurn(atTheMargin)).toBe(0);
        expect(QueueLiveApp.millisecondsToWaitForTheHourTurn(atTheMargin + 1)).toBe(QueueLiveApp.HOUR_TURN_MARGIN_MS - 1 + ONE_SECOND_MS);
    });

    test.each([
        ["a millisecond", 1],
        ["five seconds", 5 * ONE_SECOND_MS],
        ["just under the margin", QueueLiveApp.HOUR_TURN_MARGIN_MS - 1],
    ])("a case that starts %s before the turn waits until a second past it, and never longer than the longest wait", (_description, millisecondsBeforeTheTurn) =>
    {
        const startedAtMs = TURN_OF_THE_HOUR_MS - millisecondsBeforeTheTurn;
        const waitMs = QueueLiveApp.millisecondsToWaitForTheHourTurn(startedAtMs);

        expect(startedAtMs + waitMs).toBe(TURN_OF_THE_HOUR_MS + ONE_SECOND_MS);
        expect(waitMs).toBeLessThanOrEqual(QueueLiveApp.LONGEST_HOUR_TURN_WAIT_MS);
    });
});
