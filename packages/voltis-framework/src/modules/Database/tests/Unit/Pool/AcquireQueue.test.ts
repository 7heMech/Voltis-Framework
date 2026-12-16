import { describe, expect, test } from "bun:test";

import { AcquireQueue } from "#voltis/modules/Database/Pool/AcquireQueue";
import { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { PoolClosedError } from "#voltis/modules/Database/Errors/PoolClosedError";
import { PooledConnection } from "#voltis/modules/Database/Pool/PooledConnection";
import type { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/** One enqueued caller with its settle history recorded. */
type RecordedWaiter = {
    readonly resolutions: PooledConnection[];
    readonly rejections: unknown[];
};

function enqueueRecordedWaiter(
    queue: AcquireQueue,
    timeoutMs: number,
    buildTimeoutError: () => DatabaseError
): RecordedWaiter
{
    const record: RecordedWaiter = { resolutions: [], rejections: [] };

    queue.enqueue(
        {
            resolveAcquire: (connection): void =>
            {
                record.resolutions.push(connection);
            },
            rejectAcquire: (error): void =>
            {
                record.rejections.push(error);
            },
        },
        { timeoutMs, deadlineAtMonotonicMs: performance.now() + timeoutMs },
        buildTimeoutError
    );

    return record;
}

function pooledConnectionStub(): PooledConnection
{
    return new PooledConnection(new FakeDriverConnection(), 0);
}

function timeoutErrorStub(): DatabaseError
{
    return new PoolClosedError("queue-probe", "write");
}

describe("AcquireQueue", () => {
    describe("FIFO order", () => {
        test("waiters are taken strictly in arrival order", () => {
            const queue = new AcquireQueue();
            const firstArrival = enqueueRecordedWaiter(queue, 1_000, timeoutErrorStub);
            const secondArrival = enqueueRecordedWaiter(queue, 1_000, timeoutErrorStub);
            const thirdArrival = enqueueRecordedWaiter(queue, 1_000, timeoutErrorStub);

            expect(queue.waitingCount).toBe(3);

            const firstConnection = pooledConnectionStub();
            const secondConnection = pooledConnectionStub();
            const thirdConnection = pooledConnectionStub();

            queue.takeNextWaiter()?.resolveAcquire(firstConnection);
            queue.takeNextWaiter()?.resolveAcquire(secondConnection);
            queue.takeNextWaiter()?.resolveAcquire(thirdConnection);

            expect(firstArrival.resolutions).toEqual([firstConnection]);
            expect(secondArrival.resolutions).toEqual([secondConnection]);
            expect(thirdArrival.resolutions).toEqual([thirdConnection]);
            expect(queue.waitingCount).toBe(0);
        });

        test("taking from an empty queue yields null, not a phantom waiter", () => {
            expect(new AcquireQueue().takeNextWaiter()).toBe(null);
        });

        test("rejecting an empty queue reports zero turned away", () => {
            expect(new AcquireQueue().rejectAllWaiters(timeoutErrorStub)).toBe(0);
        });
    });

    describe("timeout arming and disarming", () => {
        test("a taken waiter carries the deadline it enqueued with — the disarmed timer does not erase the acquire window", () => {
            const queue = new AcquireQueue();

            queue.enqueue(
                {
                    resolveAcquire: (): void => {},
                    rejectAcquire: (): void => {},
                },
                { timeoutMs: 10_000, deadlineAtMonotonicMs: 123_456 },
                timeoutErrorStub
            );

            const takenWaiter = queue.takeNextWaiter();

            expect(takenWaiter?.deadlineAtMonotonicMs).toBe(123_456);
        });

        test("being taken disarms the timer — a served waiter is never rejected later", async () => {
            const queue = new AcquireQueue();
            const record = enqueueRecordedWaiter(queue, 25, timeoutErrorStub);

            await Bun.sleep(10);
            const takenWaiter = queue.takeNextWaiter();
            expect(takenWaiter).not.toBe(null);
            takenWaiter?.resolveAcquire(pooledConnectionStub());

            // Wait well past the original 25ms deadline: the disarmed
            // timer must never fire a contradictory rejection.
            await Bun.sleep(40);

            expect(record.resolutions).toHaveLength(1);
            expect(record.rejections).toEqual([]);
        });

        test("an expired waiter is rejected with the built error, exactly once, and leaves the queue", async () => {
            const queue = new AcquireQueue();
            const builtErrors: DatabaseError[] = [];
            const record = enqueueRecordedWaiter(queue, 15, () =>
            {
                const timeoutError = timeoutErrorStub();
                builtErrors.push(timeoutError);

                return timeoutError;
            });

            await Bun.sleep(35);

            expect(record.rejections).toHaveLength(1);
            expect(record.rejections[0]).toBe(builtErrors[0]);
            expect(queue.waitingCount).toBe(0);
        });

        test("the timeout error is built while the timing-out caller still counts itself among the waiting", async () => {
            // The pool builds its snapshot message inside this
            // callback — a sole waiter must therefore read
            // "1 callers waiting", never zero.
            const queue = new AcquireQueue();
            const waitingCountsAtBuildTime: number[] = [];

            enqueueRecordedWaiter(queue, 15, () =>
            {
                waitingCountsAtBuildTime.push(queue.waitingCount);

                return timeoutErrorStub();
            });

            await Bun.sleep(35);

            expect(waitingCountsAtBuildTime).toEqual([1]);
            expect(queue.waitingCount).toBe(0);
        });

        test("a mid-queue expiry removes only that waiter — FIFO order holds for the survivors", async () => {
            const queue = new AcquireQueue();
            const patientFirst = enqueueRecordedWaiter(queue, 1_000, timeoutErrorStub);
            const impatientSecond = enqueueRecordedWaiter(queue, 15, timeoutErrorStub);
            const patientThird = enqueueRecordedWaiter(queue, 1_000, timeoutErrorStub);

            await Bun.sleep(35);

            expect(impatientSecond.rejections).toHaveLength(1);
            expect(queue.waitingCount).toBe(2);

            queue.takeNextWaiter()?.resolveAcquire(pooledConnectionStub());
            queue.takeNextWaiter()?.resolveAcquire(pooledConnectionStub());

            expect(patientFirst.resolutions).toHaveLength(1);
            expect(patientThird.resolutions).toHaveLength(1);
        });
    });

    describe("rejectAllWaiters — the drain path", () => {
        test("every waiter is rejected with a FRESH error, the count is reported, and the timers are disarmed", async () => {
            const queue = new AcquireQueue();
            const builtErrors: DatabaseError[] = [];
            const buildRejectionError = (): DatabaseError =>
            {
                const rejectionError = timeoutErrorStub();
                builtErrors.push(rejectionError);

                return rejectionError;
            };

            const firstRecord = enqueueRecordedWaiter(queue, 20, timeoutErrorStub);
            const secondRecord = enqueueRecordedWaiter(queue, 20, timeoutErrorStub);
            const thirdRecord = enqueueRecordedWaiter(queue, 20, timeoutErrorStub);

            const rejectedCount = queue.rejectAllWaiters(buildRejectionError);

            expect(rejectedCount).toBe(3);
            expect(queue.waitingCount).toBe(0);
            expect(builtErrors).toHaveLength(3);
            expect(firstRecord.rejections).toEqual([builtErrors[0]]);
            expect(secondRecord.rejections).toEqual([builtErrors[1]]);
            expect(thirdRecord.rejections).toEqual([builtErrors[2]]);
            expect(new Set(builtErrors).size).toBe(3);

            // Past the original 20ms deadlines: the disarmed timeout
            // timers must not deliver a second, contradictory
            // rejection to any waiter.
            await Bun.sleep(40);

            expect(firstRecord.rejections).toHaveLength(1);
            expect(secondRecord.rejections).toHaveLength(1);
            expect(thirdRecord.rejections).toHaveLength(1);
        });
    });
});
