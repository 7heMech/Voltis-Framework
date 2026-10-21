import { describe, expect, test } from "bun:test";
import { waitForValue, waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The waits the live tier synchronises on the server with, which need
 * no server to prove: a wait hands back the value it settled on, keeps
 * reading until the value settles, and fails within its ceiling naming
 * what never happened — and, for a value wait, the last value it read,
 * so a timed-out count says what the server reported instead.
 */

describe("waitForValue", () => {
    test("hands back the first value that settles, reading no further", async () => {
        let readCount = 0;

        const settled = await waitForValue(() =>
        {
            readCount += 1;

            return 1;
        }, (count) => count === 1, "the count is one");

        expect(settled).toBe(1);
        expect(readCount).toBe(1);
    });

    test("keeps reading until the value settles, as a count trails the client it follows", async () => {
        const reportedCounts = [3, 3, 2, 1];
        let readCount = 0;

        const settled = await waitForValue(async () =>
        {
            const count = reportedCounts[Math.min(readCount, reportedCounts.length - 1)] ?? 0;

            readCount += 1;

            return count;
        }, (count) => count === 1, "the count has fallen to one");

        expect(settled).toBe(1);
        expect(readCount).toBe(4);
    });

    test("fails within its ceiling, naming what never happened and the last value read", async () => {
        const startedAt = performance.now();
        const failure = await FailureCapture.rejection(() => waitForValue(() => 2, (count) => count === 1, "the reaped backends have gone", 100));
        const tookMs = performance.now() - startedAt;

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe(
            "Timed out after 100ms waiting until the reaped backends have gone; the last value read was 2."
        );
        expect(tookMs).toBeGreaterThanOrEqual(100);
        expect(tookMs).toBeLessThan(1_000);
    });

    test("names a structured last value readably, not as an object placeholder", async () => {
        const failure = await FailureCapture.rejection(() => waitForValue(
            () => [{ pid: 41, state: "active" }],
            (backends) => backends.length === 0,
            "every backend has left",
            30
        ));

        expect((failure as Error).message).toContain("pid: 41");
        expect((failure as Error).message).toContain("state: \"active\"");
    });

    test("a read that throws fails the wait with that error, never a timeout", async () => {
        const readFailure = new Error("the admin connection was lost");

        const failure = await FailureCapture.rejection(() => waitForValue(() =>
        {
            throw readFailure;
        }, () => true, "anything"));

        expect(failure).toBe(readFailure);
    });
});

describe("waitUntil", () => {
    test("resolves once the condition holds", async () => {
        let readCount = 0;

        await waitUntil(() =>
        {
            readCount += 1;

            return readCount === 3;
        }, "the third read");

        expect(readCount).toBe(3);
    });

    test("fails within its ceiling, naming what never happened", async () => {
        const failure = await FailureCapture.rejection(() => waitUntil(() => false, "the lock was released", 50));

        expect((failure as Error).message).toBe("Timed out after 50ms waiting until the lock was released.");
    });
});
