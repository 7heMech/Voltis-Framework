import { describe, expect, test } from "bun:test";

import { RequestIdProcessor } from "#voltis/modules/Logging/Processors/RequestIdProcessor";
import { createTestLogRecord } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("RequestIdProcessor", () => {
    describe("process", () => {
        test("does nothing when called outside a request frame — no extra.requestId is attached", () => {
            // A record produced from a queue worker or boot path must not pick
            // up a stale request id from a previous (now-dead) request.
            const processor = new RequestIdProcessor();
            const record = createTestLogRecord();

            const processed = processor.process(record);

            expect(processed.extra.requestId).toBeUndefined();
        });

        test("attaches the active request id to records produced inside runWithRequestId", () => {
            const processor = new RequestIdProcessor();

            processor.runWithRequestId("req-123", () => {
                const record = createTestLogRecord();
                processor.process(record);

                expect(record.extra.requestId).toBe("req-123");
            });
        });
    });

    describe("currentRequestId", () => {
        test("returns null outside a frame and the bound id inside one", () => {
            const processor = new RequestIdProcessor();

            expect(processor.currentRequestId()).toBeNull();

            processor.runWithRequestId("req-abc", () => {
                expect(processor.currentRequestId()).toBe("req-abc");
            });
        });
    });

    describe("async propagation", () => {
        test("propagates the request id across awaits, microtasks, and setTimeout — AsyncLocalStorage contract", async () => {
            // This is the entire point of the processor: every log call made
            // inside the request — at any depth, across any async boundary —
            // automatically carries the same id without manual threading.
            const processor = new RequestIdProcessor();
            const observedIds: Array<string | null> = [];

            await processor.runWithRequestId("req-async", async () => {
                observedIds.push(processor.currentRequestId());

                await Promise.resolve();
                observedIds.push(processor.currentRequestId());

                await new Promise<void>((resolve) => {
                    queueMicrotask(() => {
                        observedIds.push(processor.currentRequestId());
                        resolve();
                    });
                });

                await new Promise<void>((resolve) => {
                    setTimeout(() => {
                        observedIds.push(processor.currentRequestId());
                        resolve();
                    }, 0);
                });
            });

            // All four observations should see the same id; outside the frame
            // the id should drop back to null.
            expect(observedIds).toEqual(["req-async", "req-async", "req-async", "req-async"]);
            expect(processor.currentRequestId()).toBeNull();
        });

        test("nested runWithRequestId frames inherit the inner id and restore the outer id on exit", () => {
            // Lets a job spawn a sub-task with a different id while preserving
            // the parent context for the surrounding code.
            const processor = new RequestIdProcessor();

            processor.runWithRequestId("outer", () => {
                expect(processor.currentRequestId()).toBe("outer");

                processor.runWithRequestId("inner", () => {
                    expect(processor.currentRequestId()).toBe("inner");
                });

                expect(processor.currentRequestId()).toBe("outer");
            });
        });
    });
});
