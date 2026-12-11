import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { Job } from "#voltis/modules/Application/Job";
import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import type { JobClass } from "#voltis/modules/Job/Types/JobClass";
import { QueueClosedError } from "#voltis/modules/Queue/Errors/QueueClosedError";
import { queue } from "#voltis/modules/Queue/Helpers/queue";
import { hasGlobalQueueManager } from "#voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import { Queue } from "#voltis/modules/Queue/Queue";
import { QueueGateway } from "#voltis/modules/Queue/QueueGateway";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { queueConfig } from "#voltis/modules/Testing/Internal/Queue/QueueFixtureDefaults";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * Every way code reaches the queue without a constructor to inject it
 * through: the `Queue` facade and the `queue()` helper, which fail loud
 * before a boot binds a manager; and `QueueGateway`, which a base
 * class's `queue()` goes through, which queues nowhere instead, so a
 * handler's unit test needs no queue wiring. All three reach the one
 * manager the Queue module binds, and the boot-isolation sweep clears
 * it. What the manager does with a push is its own suite's.
 */

class SendReceiptJob extends Job<{ readonly orderId: string }>
{
    public async handle(): Promise<void>
    {
        // Never run: the manager's push is recorded, not carried out.
    }
}

class PruneCacheJob extends Job
{
    public async handle(): Promise<void>
    {
        // Never run.
    }
}

/** A real manager over the fixture defaults, as the Queue module builds one, with nothing connected. */
function buildManager(): QueueManager
{
    return new QueueManager(QueueSettings.fromConfig(queueConfig, false, null), createTestServiceContainer(), new FrameworkJobRegistry());
}

/** Binds a manager whose push records its arguments instead of running anything. */
function bindRecordingManager(): { readonly manager: QueueManager; readonly pushes: unknown[][] }
{
    const manager = buildManager();
    const pushes: unknown[][] = [];

    spyOn(manager, "push").mockImplementation(async (...pushArguments: unknown[]) =>
    {
        pushes.push(pushArguments);
    });

    Queue.bind(manager);

    return { manager: manager, pushes: pushes };
}

afterEach(() =>
{
    resetFrameworkGlobals();
});

describe("the Queue facade and the queue() helper", () =>
{
    test("before a manager is bound, every read fails loud, naming the surfaces and how to bind one", async () =>
    {
        const refusal = FailureCapture.thrown(() => Queue.current(), GlobalServiceNotBoundError);

        expect(refusal.message).toBe(
            "Queue.* / queue() / QueueManager was used before the Queue module finished its boot. Ensure the " +
            "Application has been instantiated (and 'config/queue.ts' exists) before queueing jobs through the facade."
        );
        expect(() => queue()).toThrow(GlobalServiceNotBoundError);
        await FailureCapture.rejection(() => Queue.push(SendReceiptJob, { orderId: "order-42" }), GlobalServiceNotBoundError);
    });

    test("a read with nothing bound builds no manager of its own: the slot stays empty", async () =>
    {
        await FailureCapture.rejection(() => Queue.push(SendReceiptJob, { orderId: "order-42" }), GlobalServiceNotBoundError);
        FailureCapture.thrown(() => queue(), GlobalServiceNotBoundError);

        expect(hasGlobalQueueManager()).toBe(false);
    });

    test("once bound, current() and the helper both return the one manager", () =>
    {
        const manager = buildManager();

        Queue.bind(manager);

        expect(Queue.current()).toBe(manager);
        expect(queue()).toBe(manager);
    });

    test("Queue.push() hands the manager the job, its payload and its options, unchanged", async () =>
    {
        const { pushes } = bindRecordingManager();
        const options = { queue: "receipts", delay: Duration.ofSeconds(30) };

        await Queue.push(SendReceiptJob, { orderId: "order-42" }, options);

        expect(pushes).toEqual([[SendReceiptJob, { orderId: "order-42" }, options]]);
        expect(pushes[0]?.[2]).toBe(options);
    });

    test("a job with no payload is pushed with nothing after it", async () =>
    {
        const { pushes } = bindRecordingManager();
        const pruneJob: JobClass<null> = PruneCacheJob;

        await Queue.push(pruneJob);

        expect(pushes).toEqual([[PruneCacheJob]]);
    });

    test("queue().push() reaches the same manager the facade does", async () =>
    {
        const { manager, pushes } = bindRecordingManager();

        await queue().push(SendReceiptJob, { orderId: "order-7" });

        expect(queue()).toBe(manager);
        expect(pushes).toEqual([[SendReceiptJob, { orderId: "order-7" }]]);
    });

    test("a refusal from the manager reaches the facade's caller as it was thrown", async () =>
    {
        const { manager } = bindRecordingManager();
        const closed = new QueueClosedError("SendReceiptJob", "job");

        spyOn(manager, "push").mockImplementation(async () =>
        {
            throw closed;
        });

        expect(await FailureCapture.rejection(() => Queue.push(SendReceiptJob, { orderId: "order-42" }), QueueClosedError)).toBe(closed);
    });

    test("binding again replaces the manager, for a test that brings its own", () =>
    {
        const first = buildManager();
        const second = buildManager();

        Queue.bind(first);
        Queue.bind(second);

        expect(Queue.current()).toBe(second);
    });

    test("the facade's displayName survives a build that renames classes", () =>
    {
        expect(Queue.displayName).toBe("Queue");
        expect(readConstructorName(Queue)).toBe("Queue");
    });
});

describe("QueueGateway — what a base class's queue() goes through", () =>
{
    test("with no manager bound — no application booted — a job is queued nowhere, and nothing is checked", async () =>
    {
        await QueueGateway.push(SendReceiptJob, { orderId: "order-42" });

        // Not even a class that is no job is refused: with nothing
        // booted nothing could run or store it, as a handler's unit
        // test sees it.
        const notAJob = class NotAJob {} as unknown as JobClass<null>;

        await QueueGateway.push(notAJob);

        expect(hasGlobalQueueManager()).toBe(false);
    });

    test("with a manager bound, it pushes through it, the arguments unchanged", async () =>
    {
        const { pushes } = bindRecordingManager();
        const options = { maxAttempts: 2 };

        await QueueGateway.push(SendReceiptJob, { orderId: "order-42" }, options);

        expect(pushes).toEqual([[SendReceiptJob, { orderId: "order-42" }, options]]);
    });

    test("with a manager bound, a refusal reaches the caller as it was thrown", async () =>
    {
        const { manager } = bindRecordingManager();
        const closed = new QueueClosedError("SendReceiptJob", "job");

        spyOn(manager, "push").mockImplementation(async () =>
        {
            throw closed;
        });

        expect(await FailureCapture.rejection(() => QueueGateway.push(SendReceiptJob, { orderId: "order-42" }), QueueClosedError)).toBe(closed);
    });

    test("the gateway's runtime imports stop at the slot, since base classes in other modules import it", () =>
    {
        const graph = RuntimeImportGraph.ofFramework();
        const closure = graph.runtimeClosureOf(join(graph.modulesRoot, "Queue/QueueGateway.ts"));
        const outsideTheSlot = closure.filter((modulesRelativePath) =>
            modulesRelativePath !== "Queue/QueueGateway.ts"
            && modulesRelativePath !== "Queue/Internal/GlobalQueueManagerAccessor.ts"
            && modulesRelativePath.startsWith("Container/GlobalSlots/") === false
            && modulesRelativePath !== "Container/Types/Lifetime.ts");

        // The manager is named as a type only: loading it would pull the
        // drivers and the Database module into every base class.
        expect(outsideTheSlot).toEqual([]);
        expect(closure).toContain("Queue/Internal/GlobalQueueManagerAccessor.ts");
        expect(closure).not.toContain("Queue/QueueManager.ts");
    });

    test("the gateway's displayName survives a build that renames classes", () =>
    {
        expect(QueueGateway.displayName).toBe("QueueGateway");
    });
});

describe("the slot behind all three", () =>
{
    test("the facade binds the slot the gateway reads, so a bound manager reaches a base class's queue() too", async () =>
    {
        const { pushes } = bindRecordingManager();

        expect(hasGlobalQueueManager()).toBe(true);

        await QueueGateway.push(SendReceiptJob, { orderId: "order-1" });
        await Queue.push(SendReceiptJob, { orderId: "order-2" });

        expect(pushes.map((pushArguments) => pushArguments[1])).toEqual([{ orderId: "order-1" }, { orderId: "order-2" }]);
    });

    test("the slot lives on globalThis under its explicit key, so every bundle copy of the framework shares one binding", () =>
    {
        const slotSymbol = Symbol.for("voltis.framework.GlobalQueueManagerAccessor.slot");

        expect(slotSymbol in globalThis).toBe(false);

        Queue.bind(buildManager());

        expect(slotSymbol in globalThis).toBe(true);
    });

    test("the boot-isolation sweep clears the slot, so one test's manager never reaches the next", () =>
    {
        Queue.bind(buildManager());

        expect(hasGlobalQueueManager()).toBe(true);

        resetFrameworkGlobals();

        expect(hasGlobalQueueManager()).toBe(false);
        expect(() => Queue.current()).toThrow(GlobalServiceNotBoundError);
    });
});
