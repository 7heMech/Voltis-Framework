import { describe, expect, test } from "bun:test";

import { LogQueue } from "@voltis/modules/Logging/LogQueue";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

function makeRecord(message: string): LogRecord
{
    return createTestLogRecord({ message: message });
}

/** Lets the event loop turn `turns` times, which is how a scheduled drain gets to run. */
async function waitForEventLoopTurns(turns: number): Promise<void>
{
    for (let turn = 0; turn < turns; turn += 1)
    {
        await new Promise<void>((resolve) =>
        {
            setImmediate(resolve);
        });
    }
}

describe("LogQueue", () => {
    describe("enqueue", () => {
        test("returns synchronously — enqueueing must never block the call site", () => {
            const queue = new LogQueue({
                maxSize: 10,
                processRecord: () => Promise.resolve(),
            });

            const startTime = performance.now();
            queue.enqueue(makeRecord("first"));
            const elapsed = performance.now() - startTime;

            // Enqueue is the hot path on every log call. We want sub-millisecond
            // for a single enqueue; allow a generous slack for slow CI runners.
            expect(elapsed).toBeLessThan(5);
        });

        test("schedules a drain on the next event-loop tick", async () => {
            const processedRecords: LogRecord[] = [];
            const queue = new LogQueue({
                maxSize: 10,
                processRecord: function(record) {
                    processedRecords.push(record);
                    return Promise.resolve();
                },
            });

            queue.enqueue(makeRecord("first"));
            queue.enqueue(makeRecord("second"));

            // Synchronously the records have not been processed yet — drain
            // happens on the next tick via setImmediate.
            expect(processedRecords).toHaveLength(0);

            await queue.flush();

            expect(processedRecords.map((r) => r.message)).toEqual(["first", "second"]);
        });

        test("processes records in enqueue order — transports must observe the same sequence call sites produced", async () => {
            const processedRecords: LogRecord[] = [];
            const queue = new LogQueue({
                maxSize: 10,
                processRecord: function(record) {
                    processedRecords.push(record);
                    return Promise.resolve();
                },
            });

            for (let index = 1; index <= 5; index++)
            {
                queue.enqueue(makeRecord(`message-${index}`));
            }

            await queue.flush();

            expect(processedRecords.map((r) => r.message)).toEqual([
                "message-1",
                "message-2",
                "message-3",
                "message-4",
                "message-5",
            ]);
        });
    });

    describe("overflow handling", () => {
        test("drops the oldest record when enqueueing past maxSize", async () => {
            // Without an `onOverflow` callback, the queue falls back to a
            // console.error diagnostic at the end of the drain. We swallow
            // that here so the test output stays clean.
            const originalErrorWriter = console.error;
            console.error = function() { /* noop */ };

            try
            {
                const processedRecords: LogRecord[] = [];
                const queue = new LogQueue({
                    maxSize: 2,
                    processRecord: function(record) {
                        processedRecords.push(record);
                        return Promise.resolve();
                    },
                });

                // Enqueue three but cap is two — oldest ("a") must be dropped.
                queue.enqueue(makeRecord("a"));
                queue.enqueue(makeRecord("b"));
                queue.enqueue(makeRecord("c"));

                await queue.flush();

                expect(processedRecords.map((r) => r.message)).toEqual(["b", "c"]);
                expect(queue.droppedCount()).toBe(1);
            }
            finally
            {
                console.error = originalErrorWriter;
            }
        });

        test("emits a single overflow callback per drain cycle, not per dropped record", async () => {
            // The diagnostic must never flood — a burst of 50 drops produces one
            // visible warning, not 50.
            const overflowCallbackCalls: Array<{ droppedThisCycle: number; totalDropped: number }> = [];
            const processedRecords: LogRecord[] = [];

            const queue = new LogQueue({
                maxSize: 2,
                processRecord: function(record) {
                    processedRecords.push(record);
                    return Promise.resolve();
                },
                onOverflow: function(droppedThisCycle, totalDropped) {
                    overflowCallbackCalls.push({
                        droppedThisCycle: droppedThisCycle,
                        totalDropped: totalDropped,
                    });
                },
            });

            for (let index = 0; index < 5; index++)
            {
                queue.enqueue(makeRecord(`msg-${index}`));
            }

            await queue.flush();

            expect(overflowCallbackCalls).toHaveLength(1);
            expect(overflowCallbackCalls[0]?.droppedThisCycle).toBe(3);
            expect(overflowCallbackCalls[0]?.totalDropped).toBe(3);
        });

        test("resets the per-cycle drop counter after each drain so subsequent overflows are reported separately", async () => {
            const overflowCallbackCalls: Array<{ droppedThisCycle: number; totalDropped: number }> = [];

            const queue = new LogQueue({
                maxSize: 1,
                processRecord: () => Promise.resolve(),
                onOverflow: function(droppedThisCycle, totalDropped) {
                    overflowCallbackCalls.push({
                        droppedThisCycle: droppedThisCycle,
                        totalDropped: totalDropped,
                    });
                },
            });

            queue.enqueue(makeRecord("a"));
            queue.enqueue(makeRecord("b")); // first drop
            await queue.flush();

            queue.enqueue(makeRecord("c"));
            queue.enqueue(makeRecord("d")); // second drop, separate cycle
            await queue.flush();

            expect(overflowCallbackCalls).toHaveLength(2);
            expect(overflowCallbackCalls[0]).toEqual({ droppedThisCycle: 1, totalDropped: 1 });
            expect(overflowCallbackCalls[1]).toEqual({ droppedThisCycle: 1, totalDropped: 2 });
        });

        test("does not invoke onOverflow for clean drains where no records were dropped", async () => {
            let overflowCallbackInvocations = 0;

            const queue = new LogQueue({
                maxSize: 10,
                processRecord: () => Promise.resolve(),
                onOverflow: () => {
                    overflowCallbackInvocations++;
                },
            });

            queue.enqueue(makeRecord("one"));
            queue.enqueue(makeRecord("two"));

            await queue.flush();

            expect(overflowCallbackInvocations).toBe(0);
        });
    });

    describe("resize", () => {
        test("updates capacity in place — does not lose currently-pending records", () => {
            const queue = new LogQueue({
                maxSize: 5,
                processRecord: () => Promise.resolve(),
            });

            queue.enqueue(makeRecord("a"));
            queue.enqueue(makeRecord("b"));
            expect(queue.size()).toBe(2);

            // Growing the cap must keep the existing backlog intact.
            queue.resize(20);

            expect(queue.size()).toBe(2);
            expect(queue.droppedCount()).toBe(0);
        });

        test("trims oldest records when shrinking below the current backlog", async () => {
            const originalErrorWriter = console.error;
            console.error = function() { /* noop */ };

            try
            {
                const queue = new LogQueue({
                    maxSize: 10,
                    processRecord: () => Promise.resolve(),
                });

                for (let index = 0; index < 5; index++)
                {
                    queue.enqueue(makeRecord(`msg-${index}`));
                }

                queue.resize(2);

                expect(queue.size()).toBe(2);
                expect(queue.droppedCount()).toBe(3);

                // Drain the residual backlog so the test does not bleed work
                // into the next test's tick.
                await queue.flush();
            }
            finally
            {
                console.error = originalErrorWriter;
            }
        });

        test("counts trimmed records toward the per-cycle overflow callback", async () => {
            const overflowCallbackCalls: Array<{ droppedThisCycle: number; totalDropped: number }> = [];

            const queue = new LogQueue({
                maxSize: 10,
                processRecord: () => Promise.resolve(),
                onOverflow: function(droppedThisCycle, totalDropped) {
                    overflowCallbackCalls.push({
                        droppedThisCycle: droppedThisCycle,
                        totalDropped: totalDropped,
                    });
                },
            });

            for (let index = 0; index < 4; index++)
            {
                queue.enqueue(makeRecord(`msg-${index}`));
            }
            queue.resize(1); // trims 3 records

            await queue.flush();

            expect(overflowCallbackCalls).toHaveLength(1);
            expect(overflowCallbackCalls[0]?.droppedThisCycle).toBe(3);
            expect(overflowCallbackCalls[0]?.totalDropped).toBe(3);
        });
    });

    describe("flush", () => {
        test("resolves once every queued record has been processed", async () => {
            const processedRecords: LogRecord[] = [];

            const queue = new LogQueue({
                maxSize: 100,
                processRecord: async function(record) {
                    // Simulate slow transport I/O so the test exercises the
                    // await path inside the drain loop.
                    await Promise.resolve();
                    processedRecords.push(record);
                },
            });

            queue.enqueue(makeRecord("first"));
            queue.enqueue(makeRecord("second"));

            await queue.flush();

            expect(processedRecords).toHaveLength(2);
            expect(queue.size()).toBe(0);
        });

        test("awaits records enqueued during the flush as well", async () => {
            // A processor that re-logs (e.g. a transport that emits a downstream
            // log call) must not leave the queue with stale entries after flush.
            const processedRecords: LogRecord[] = [];
            let firstRecordHandled = false;

            const queue = new LogQueue({
                maxSize: 100,
                processRecord: function(record) {
                    processedRecords.push(record);

                    if (!firstRecordHandled)
                    {
                        firstRecordHandled = true;
                        queue.enqueue(makeRecord("late-arrival"));
                    }

                    return Promise.resolve();
                },
            });

            queue.enqueue(makeRecord("first"));

            await queue.flush();

            expect(processedRecords.map((r) => r.message)).toEqual(["first", "late-arrival"]);
            expect(queue.size()).toBe(0);
        });
    });

    describe("a record queued as a drain ends", () => {
        test.each([1, 2])(
            "is processed without another enqueue or a flush to start it (queued %i microtask(s) after the drain's last record)",
            async (microtasksAfterLastRecord) => {
                // Regression: the drain has seen an empty queue but has not
                // yet cleared itself, so this enqueue finds a drain running
                // and schedules none. Unless the finishing drain schedules
                // one, the record waits for the app's next log call, which
                // may be hours away.
                const processedMessages: string[] = [];
                let hasQueuedLateRecord = false;

                const queue: LogQueue = new LogQueue({
                    maxSize: 10,
                    processRecord: async function(record) {
                        processedMessages.push(record.message);

                        if (hasQueuedLateRecord)
                        {
                            return;
                        }

                        hasQueuedLateRecord = true;

                        let afterLastRecord: Promise<void> = Promise.resolve();

                        for (let hop = 0; hop < microtasksAfterLastRecord; hop += 1)
                        {
                            afterLastRecord = afterLastRecord.then(() => undefined);
                        }

                        void afterLastRecord.then(() =>
                        {
                            queue.enqueue(makeRecord("queued-as-the-drain-ended"));
                        });
                    },
                });

                queue.enqueue(makeRecord("first"));

                // Never flush() here: a flush starts a drain for whatever
                // is waiting, which is the very thing this case must see
                // happen on its own.
                await waitForEventLoopTurns(5);

                expect(processedMessages).toEqual(["first", "queued-as-the-drain-ended"]);
                expect(queue.size()).toBe(0);
            }
        );
    });

    describe("drain failures", () => {
        test("does not crash when processRecord rejects — keeps the queue usable", async () => {
            // The drain loop wraps processRecord errors so a single misbehaving
            // record can never poison the queue for subsequent records.
            // We swallow the console.error noise via a stub.
            const originalErrorWriter = console.error;
            console.error = function() { /* noop for clean test output */ };

            try
            {
                let invocationCount = 0;

                const queue = new LogQueue({
                    maxSize: 10,
                    processRecord: function() {
                        invocationCount++;

                        if (invocationCount === 1)
                        {
                            throw new Error("simulated transport failure");
                        }

                        return Promise.resolve();
                    },
                });

                queue.enqueue(makeRecord("doomed"));

                await queue.flush();

                queue.enqueue(makeRecord("survivor"));

                await queue.flush();

                expect(invocationCount).toBe(2);
            }
            finally
            {
                console.error = originalErrorWriter;
            }
        });
    });
});
