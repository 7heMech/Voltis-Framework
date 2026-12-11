import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { DatabaseTransaction } from "#voltis/modules/Database/Transactions/DatabaseTransaction";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { EventDispatcher } from "#voltis/modules/Events/EventDispatcher";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { QueuedListenerPayload } from "#voltis/modules/Job/Payload/QueuedListenerPayload";
import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { wireLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { WiredLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LiveQueueStore } from "#voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { ParcelDispatchedEvent } from "../fixtures/pushes-history-app/modules/Warehouse/Application/Events/ParcelDispatchedEvent";
import { ArchiveDispatchNote } from "../fixtures/pushes-history-app/modules/Warehouse/Application/Listeners/ArchiveDispatchNote";
import { NotifyCourier } from "../fixtures/pushes-history-app/modules/Warehouse/Application/Listeners/NotifyCourier";

/**
 * A delivery to a queued listener on a database connection, against real
 * Postgres: the event dispatcher, connected to the queue as the Queue
 * module connects it at boot, hands each queued listener's turn to
 * `QueueManager.pushListener()`, and the database driver stores it as a
 * row of kind `listener`, naming the listener's class and carrying the
 * event, with the queue, delay and attempts the listener's class
 * declares. A delivery stands or falls with the transactions around the
 * dispatch, as a job does.
 *
 * The fixture (`pushes-history-app`) has one event and two queued
 * listeners: `NotifyCourier` names its queue, a fifteen-minute delay and
 * two attempts, and `ArchiveDispatchNote` names only the `archived`
 * queue connection, which writes through the database connection
 * `archive`, so one dispatch places one delivery on each database
 * connection. Both database connections reach the same database, under
 * the test file's schema, so one set of queue tables holds both rows.
 *
 * Runs only under the open gate (`bun run test:queue:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_listener_rows" });

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/pushes-history-app", import.meta.url));

/** The module the registrations are made for, as a boot names it. */
const MODULE_LABEL = "modules/Warehouse/WarehouseModule.ts";

const QUEUE_CONFIG: QueueConfigShape = {
    default: "database",
    connections: {
        database: { driver: "database", connection: "primary" },
        archived: { driver: "database", connection: "archive" },
    },
};

/** When every delivery in this suite is queued: the framework clock is frozen here. */
const DISPATCHED_AT: Instant = Instant.fromIso("2026-11-11T14:30:00.250Z");

/** `NotifyCourier`'s own delay, as its class declares it. */
const COURIER_DELAY: Duration = Duration.ofMinutes(15);

/** A row of the jobs table, as a case reads it back. */
type StoredDeliveryRow = {
    readonly kind: unknown;
    readonly job: unknown;
    readonly queue: unknown;
    readonly attempts: unknown;
    readonly maxAttempts: unknown;
    readonly timeoutMs: unknown;
    readonly onLeaseLost: unknown;
    readonly runOnce: unknown;
    readonly availableAt: Instant;
    readonly createdAt: Instant;
    readonly payload: unknown;
};

/** What a case throws from a transaction's callback to roll it back. */
class RollbackRequested extends Error
{
    public constructor()
    {
        super("The case asked for a rollback.");
        this.name = "RollbackRequested";
    }
}

let fixtureTree: ScannedFixtureTree | null = null;
let store: LiveQueueStore | null = null;
let twoConnections: WiredLiveManager | null = null;
let restoreLogger: () => void = () => {};

function requireStore(): LiveQueueStore
{
    if (store === null)
    {
        throw new Error("The live queue store was not opened: the gate is closed, or beforeAll() failed.");
    }

    return store;
}

function requireFixtureTree(): ScannedFixtureTree
{
    if (fixtureTree === null)
    {
        throw new Error("The fixture was not scanned: the gate is closed, or beforeAll() failed.");
    }

    return fixtureTree;
}

function requireTwoConnections(): DatabaseManager
{
    if (twoConnections === null)
    {
        throw new Error("The two-connection database manager was not wired: the gate is closed, or beforeAll() failed.");
    }

    return twoConnections.manager;
}

/**
 * A dispatcher over a fresh container of the fixture, connected to a
 * queue manager whose connections write through the two-connection
 * database manager, as the Queue module connects them at boot, with both
 * queued listeners registered for the fixture's event and the
 * registration window closed, as a boot leaves it.
 */
function connectedDispatcher(): EventDispatcher
{
    const container = requireFixtureTree().createContainer();

    // The container only uses the class as a lookup token, as the
    // Database module's own registration does.
    container.registerFrameworkSingleton(
        DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
        requireTwoConnections(),
        "DatabaseManager"
    );

    const queueManager = new QueueManager(QueueSettings.fromConfig(QUEUE_CONFIG, false, null), container, new FrameworkJobRegistry());
    const dispatcher = new EventDispatcher(container);

    dispatcher.connectQueuedDelivery({
        requireQueueableListener: (listenerClass) =>
        {
            queueManager.requireQueueableListener(listenerClass);
        },
        requireQueueableEvent: (event) =>
        {
            queueManager.requireQueueableEvent(event);
        },
        push: async (listenerClass, event) =>
        {
            await queueManager.pushListener(listenerClass, event);
        },
    });

    const window = dispatcher.openRegistration();

    window.registrarFor(MODULE_LABEL).listen(ParcelDispatchedEvent, [NotifyCourier, ArchiveDispatchNote]);
    window.close();

    return dispatcher;
}

/** The fixture class key of `className`, which a delivery's row names its listener or its event by. */
function classKeyOf(className: string): string
{
    return requireFixtureTree().classKeyOf(className);
}

/** Every row of the jobs table, as another connection sees it, keyed by the class name its key ends in. */
async function storedDeliveriesByListener(): Promise<ReadonlyMap<string, StoredDeliveryRow>>
{
    const rows = await requireStore().rowsOf("jobs", "job");

    return new Map(rows.map((row) =>
    {
        const delivery: StoredDeliveryRow = {
            kind: row["kind"],
            job: row["job"],
            queue: row["queue"],
            attempts: row["attempts"],
            maxAttempts: row["max_attempts"],
            timeoutMs: row["timeout_ms"],
            onLeaseLost: row["on_lease_lost"],
            runOnce: row["run_once"],
            availableAt: row["available_at"] as Instant,
            createdAt: row["created_at"] as Instant,
            payload: row["payload"],
        };

        return [String(row["job"]).split("#").at(-1) ?? "", delivery];
    }));
}

/** The class names of the listeners the jobs table holds a delivery to, as another connection sees it, sorted. */
async function listenersWithStoredDeliveries(): Promise<readonly string[]>
{
    return [...(await storedDeliveriesByListener()).keys()].sort();
}

/** The class names of the listeners a transaction's own session sees a delivery to, sorted. */
async function listenersSeenBy(transaction: DatabaseTransaction): Promise<readonly string[]>
{
    const rows = await transaction.select(`select job from ${requireStore().qualifiedName("jobs")} order by job`);

    return rows.map((row) => String(row["job"]).split("#").at(-1) ?? "");
}

/** Freezes the framework clock at `instant`, which the queue stamps each delivery's times from. */
function freezeClockAt(instant: Instant): void
{
    Clock.bind(new FrozenClock(instant));
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    ensureTestLoggerBootstrapped();

    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
    store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-rows-store" });
    twoConnections = wireLiveManager(harness, {
        applicationName: "voltis-live-queue-rows-primary",
        withEncryption: false,
        databaseConfig: {
            connections: {
                primary: harness.connectionConfigEntry({ applicationName: "voltis-live-queue-rows-primary" }),
                archive: harness.connectionConfigEntry({ applicationName: "voltis-live-queue-rows-archive" }),
            },
        },
    });
});

afterAll(async () =>
{
    await twoConnections?.manager.shutdown();
    await store?.close();
    await harness.stop();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    restoreLogger = installCapturingLogger().restore;
    freezeClockAt(DISPATCHED_AT);

    await requireStore().empty();
});

afterEach(() =>
{
    resetBoundClock();
    restoreLogger();
    restoreLogger = () => {};
});

describe("a dispatch stores one row of kind listener for each queued listener's delivery", () =>
{
    liveTest("each row names its listener, carries the event, and takes the queue, delay and attempts its listener's class declares, the rest from config", async () =>
    {
        const event = new ParcelDispatchedEvent("parcel-7", 1_250);

        await runInTestRequestScope(async () =>
        {
            await connectedDispatcher().dispatch(event);
        });

        const deliveries = await storedDeliveriesByListener();
        const expectedPayload = {
            event: classKeyOf("ParcelDispatchedEvent"),
            fields: { parcelId: "parcel-7", weightGrams: 1_250, eventId: event.eventId },
        };

        expect([...deliveries.keys()].sort()).toEqual(["ArchiveDispatchNote", "NotifyCourier"]);
        expect(deliveries.get("NotifyCourier")).toMatchObject({
            kind: "listener",
            job: classKeyOf("NotifyCourier"),
            queue: "couriers",
            attempts: 0,
            maxAttempts: 2,
            timeoutMs: QueueSettings.DEFAULT_JOB_TIMEOUT_MS,
            onLeaseLost: LeaseLost.Retry,
            runOnce: false,
            payload: expectedPayload,
        });
        expect(deliveries.get("ArchiveDispatchNote")).toMatchObject({
            kind: "listener",
            job: classKeyOf("ArchiveDispatchNote"),
            queue: QueueSettings.DEFAULT_QUEUE,
            attempts: 0,
            maxAttempts: QueueSettings.DEFAULT_MAX_ATTEMPTS,
            payload: expectedPayload,
        });
    });

    liveTest("the listener's delay is counted from the dispatch: its row becomes available that long after it was created, while a listener with none is available at once", async () =>
    {
        await connectedDispatcher().dispatch(new ParcelDispatchedEvent("parcel-8", 900));

        const deliveries = await storedDeliveriesByListener();
        const courier = deliveries.get("NotifyCourier");
        const archive = deliveries.get("ArchiveDispatchNote");

        expect(courier?.createdAt.equals(DISPATCHED_AT)).toBe(true);
        expect(courier?.availableAt.equals(DISPATCHED_AT.plus(COURIER_DELAY))).toBe(true);
        expect(archive?.createdAt.equals(DISPATCHED_AT)).toBe(true);
        expect(archive?.availableAt.equals(DISPATCHED_AT)).toBe(true);
    });

    liveTest("a worker cannot take the delayed delivery a millisecond before its delay ends, then takes it as a delivery to its listener, with no part of the delay counted as a wait", async () =>
    {
        await connectedDispatcher().dispatch(new ParcelDispatchedEvent("parcel-9", 400));

        const couriers = { kind: "named", queues: ["couriers"] } as const;
        const lease = Duration.ofMinutes(1);
        const delayEnds = DISPATCHED_AT.plus(COURIER_DELAY);

        freezeClockAt(delayEnds.minus(Duration.ofMilliseconds(1)));

        const beforeTheDelayEnds = await requireStore().driver.reserve(couriers, "voltis-live-worker", lease);

        freezeClockAt(delayEnds);

        const reservation = TestJobEnvelopes.reservationOf(await requireStore().driver.reserve(couriers, "voltis-live-worker", lease));

        expect(beforeTheDelayEnds).toEqual({ outcome: "none" });
        expect(reservation.envelope).toMatchObject({ kind: "listener", job: classKeyOf("NotifyCourier"), queue: "couriers", attempts: 1 });
        expect(reservation.waitMs).toBe(0);
        expect(reservation.disposition).toEqual({ action: "run" });
    });

    // jsonb keeps text and numbers as JSON states them, but reorders keys:
    // a worker rebuilds the event from what the row holds, so what it reads
    // must be what was dispatched, field by field, with its keys in the one
    // sorted order decoding gives on every driver.
    liveTest("the event a worker reads back from the row has the dispatched fields, keys sorted, text with emoji, combining marks and a line separator and a number past 2^53 among them", async () =>
    {
        const parcelId = "parcel \u{1F4E6} Zoe\u0308 \u2028 \u00E9";
        const weightGrams = 2 ** 53 + 2;
        const event = new ParcelDispatchedEvent(parcelId, weightGrams);

        await connectedDispatcher().dispatch(event);

        const reservation = TestJobEnvelopes.reservationOf(
            await requireStore().driver.reserve({ kind: "named", queues: [QueueSettings.DEFAULT_QUEUE] }, "voltis-live-worker", Duration.ofMinutes(1))
        );
        const delivery = QueuedListenerPayload.decode(reservation.envelope.payload);

        expect(reservation.envelope.job).toBe(classKeyOf("ArchiveDispatchNote"));
        expect(delivery.eventClassKey).toBe(classKeyOf("ParcelDispatchedEvent"));
        expect(delivery.fields["parcelId"]).toBe(parcelId);
        expect(delivery.fields["weightGrams"]).toBe(weightGrams);
        expect(delivery.fields["eventId"]).toBe(event.eventId);
        expect((delivery.fields["occurredAt"] as Instant).equals(DISPATCHED_AT)).toBe(true);

        // The row holds them in jsonb's order, parcelId before occurredAt
        // by its length; decoding sorts them.
        const storedFields = (reservation.envelope.payload as { readonly fields: Readonly<Record<string, unknown>> }).fields;

        expect(Object.keys(storedFields)).toEqual(["eventId", "parcelId", "occurredAt", "weightGrams"]);
        expect(Object.keys(delivery.fields)).toEqual(["eventId", "occurredAt", "parcelId", "weightGrams"]);
    });
});

describe("a delivery stands or falls with the transactions around the dispatch", () =>
{
    liveTest("inside a transaction on 'primary', the delivery written through it joins, seen by the transaction's session and not by another connection, while the one for 'archive' waits for the COMMIT", async () =>
    {
        const dispatcher = connectedDispatcher();

        const seenInside = await requireTwoConnections().connection("primary").transaction(async (transaction) =>
        {
            await dispatcher.dispatch(new ParcelDispatchedEvent("parcel-10", 300));

            return { bySession: await listenersSeenBy(transaction), byAnotherConnection: await listenersWithStoredDeliveries() };
        });

        expect(seenInside).toEqual({ bySession: ["NotifyCourier"], byAnotherConnection: [] });
        expect(await listenersWithStoredDeliveries()).toEqual(["ArchiveDispatchNote", "NotifyCourier"]);
    });

    liveTest.each([
        ["'primary', which the courier's delivery joins and the archive's waits on", "primary", ["NotifyCourier"]],
        ["'archive', which the archive's delivery joins and the courier's waits on", "archive", ["ArchiveDispatchNote"]],
    ] as const)("a rolled-back transaction on %s drops both deliveries, the joined one with the rollback and the waiting one with its hook", async (_label, connectionName, joinedListeners) =>
    {
        const dispatcher = connectedDispatcher();
        const seenInside: (readonly string[])[] = [];

        await FailureCapture.rejection(
            async () => await requireTwoConnections().connection(connectionName).transaction(async (transaction) =>
            {
                await dispatcher.dispatch(new ParcelDispatchedEvent("parcel-11", 200));
                seenInside.push(await listenersSeenBy(transaction));

                throw new RollbackRequested();
            }),
            RollbackRequested
        );

        // The joined delivery's INSERT had been sent inside the transaction,
        // so the rollback, not a push that never happened, removed it.
        expect(seenInside).toEqual([joinedListeners]);
        expect(await listenersWithStoredDeliveries()).toEqual([]);
    });

    liveTest("a savepoint scope's rollback drops the deliveries of a dispatch inside it, and keeps those of a dispatch beside it", async () =>
    {
        const dispatcher = connectedDispatcher();
        const insideTheScope = new ParcelDispatchedEvent("inside the scope", 1);
        const besideTheScope = new ParcelDispatchedEvent("beside the scope", 2);

        await requireTwoConnections().connection("primary").transaction(async (transaction) =>
        {
            await FailureCapture.rejection(async () => await transaction.savepoint(async () =>
            {
                await dispatcher.dispatch(insideTheScope);

                throw new RollbackRequested();
            }), RollbackRequested);

            await dispatcher.dispatch(besideTheScope);
        });

        const result = await harness.adminExecute(
            `select payload->'fields'->>'eventId' as event_id from ${requireStore().qualifiedName("jobs")} order by job`
        );

        expect(result.rows.map((row) => row["event_id"])).toEqual([besideTheScope.eventId, besideTheScope.eventId]);
    });
});
