import { describe, expect, test } from "bun:test";

import { QueueHistoryCommand } from "@voltis/modules/Console/QueueControl/QueueHistoryCommand";

/**
 * What the history commands share beyond their reads: how long a job has
 * run or waited, written as `queue:stats` shows it. Each unit's edge is
 * pinned, so a span is never shown in the unit below or above the one it
 * reaches, and the remainder is the next unit down, never a rounded one.
 */

/** A history command that only exposes the shared span wording. */
class SpanDescribingCommand extends QueueHistoryCommand
{
    public static override readonly displayName: string = "SpanDescribingCommand";

    public spanOf(durationMs: number): string
    {
        return this.describeSpan(durationMs);
    }

    public handle(): number
    {
        return 0;
    }
}

const MINUTE_MS: number = 60_000;
const HOUR_MS: number = 60 * MINUTE_MS;
const DAY_MS: number = 24 * HOUR_MS;

describe("QueueHistoryCommand.describeSpan", () =>
{
    const command = new SpanDescribingCommand();

    test.each([
        [0, "0ms"],
        [1, "1ms"],
        [999, "999ms"],
        [1_000, "1s"],
        [1_999, "1s"],
        [59_999, "59s"],
        [MINUTE_MS, "1m 0s"],
        [MINUTE_MS + 1_500, "1m 1s"],
        [HOUR_MS - 1, "59m 59s"],
        [HOUR_MS, "1h 0m"],
        [HOUR_MS + 59 * MINUTE_MS + 59_999, "1h 59m"],
        [DAY_MS - 1, "23h 59m"],
        [DAY_MS, "1d 0h"],
        [3 * DAY_MS + 5 * HOUR_MS + 59 * MINUTE_MS, "3d 5h"],
    ])("%p ms is shown as %p", (durationMs, expectedText) =>
    {
        expect(command.spanOf(durationMs)).toBe(expectedText);
    });

    test("a negative span, from a clock that moved back between two reads, is shown as 0ms, never with a minus sign", () =>
    {
        expect(command.spanOf(-250)).toBe("0ms");
    });

    test("a span of 25 days, past what an integer column holds in milliseconds, is still shown in days", () =>
    {
        expect(command.spanOf(25 * DAY_MS)).toBe("25d 0h");
    });
});
