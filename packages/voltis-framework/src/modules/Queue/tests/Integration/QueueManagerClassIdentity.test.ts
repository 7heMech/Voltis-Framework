import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Job } from "@voltis/modules/Application/Job";
import { Listener } from "@voltis/modules/Application/Listener";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { QueueClosedError } from "@voltis/modules/Queue/Errors/QueueClosedError";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { queueConfig } from "@voltis/modules/Testing/Internal/Queue/QueueFixtureDefaults";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ListenerConstructor } from "@voltis/modules/Events/Types/ListenerConstructor";
import { ReportsPurgedEvent as ScannedReportsPurgedEvent } from "../fixtures/class-identity/modules/Reports/Application/Events/ReportsPurgedEvent";
import { PurgeReportsJob as ScannedPurgeReportsJob } from "../fixtures/class-identity/modules/Reports/Application/Jobs/PurgeReportsJob";
import { NotifyAuditors as ScannedNotifyAuditors } from "../fixtures/class-identity/modules/Reports/Application/Listeners/NotifyAuditors";

/**
 * A push refuses a job class, and a queued delivery a listener or event
 * class, whose key loads a different class. In development `placementOf()`
 * finds a class by its name, so a class the container never scanned that
 * shares its name with one scanned class is placed under that class's key,
 * and a worker would run the scanned class instead. The queue loads the key
 * and compares the class it gives with the one queued, so development
 * refuses it as unscanned, as a build does. (VOLT-760 tracks making
 * placement itself match by identity.)
 */

/** Declared outside the scanned tree, with the scanned job's name. */
class PurgeReportsJob extends Job<null>
{
    public async handle(): Promise<void>
    {
        // Never run.
    }
}

/** Declared outside the scanned tree, with the scanned listener's name. */
class NotifyAuditors extends Listener
{
    public static override readonly queued: boolean = true;

    public async handle(_event: ScannedReportsPurgedEvent): Promise<void>
    {
        // Never run.
    }
}

/** Declared outside the scanned tree, with the scanned event's name. */
class ReportsPurgedEvent extends ApplicationEvent
{
    public constructor(public readonly purgedCount: number)
    {
        super();
    }
}

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/class-identity", import.meta.url));

let fixtureTree: ScannedFixtureTree;

function queueManagerOver(container: ServiceContainer): QueueManager
{
    return new QueueManager(QueueSettings.fromConfig(queueConfig, false, null), container, new FrameworkJobRegistry());
}

async function pushFailure(manager: QueueManager, jobClass: typeof PurgeReportsJob): Promise<unknown>
{
    return manager.push(jobClass).then(() => null, (failure: unknown) => failure);
}

async function deliveryFailure(
    manager: QueueManager,
    listenerClass: typeof NotifyAuditors,
    event: ApplicationEvent
): Promise<unknown>
{
    // A listener class names the event it hears; the queue takes any
    // listener, as the event dispatcher hands it one erased to the base.
    return manager.pushListener(listenerClass as unknown as ListenerConstructor, event).then(() => null, (failure: unknown) => failure);
}

beforeAll(async () =>
{
    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
});

describe("QueueManager.push(): the class a job's key loads must be the class queued", () =>
{
    test("in development, a class that only shares a scanned job's name is placed by name, and the push refuses it as unscanned", async () =>
    {
        const container = fixtureTree.createContainer();

        // What the push guards against: placement by name alone answers
        // with the scanned job's key for a class the container never saw.
        expect(container.placementOf(PurgeReportsJob)).toMatchObject({ outcome: "placed" });

        const failure = await pushFailure(queueManagerOver(container), PurgeReportsJob);

        expect(failure).toBeInstanceOf(InvalidJobClassError);
        expect(failure).toMatchObject({ className: "PurgeReportsJob", reason: "unscanned", role: "job" });
        expect((failure as Error).message).toContain("the container knows no such class among those scanned");
    });

    test("the class is judged before the queue's state, so a look-alike pushed to a closed queue is still refused as unscanned", async () =>
    {
        const manager = queueManagerOver(fixtureTree.createContainer());

        manager.close();

        expect(await pushFailure(manager, PurgeReportsJob)).toMatchObject({ reason: "unscanned", role: "job" });
    });

    test("in development, the scanned job itself passes, and the push goes on to its next check", async () =>
    {
        const manager = queueManagerOver(fixtureTree.createContainer());

        manager.close();

        // A closed queue is checked after the class, so reaching it means
        // the scanned job's key loaded the very class pushed.
        expect(await pushFailure(manager, ScannedPurgeReportsJob)).toBeInstanceOf(QueueClosedError);
    });

    test("in a build, both answers are the same: the look-alike is refused as unscanned, and the scanned job passes", async () =>
    {
        const container = fixtureTree.createContainer({
            compiledClassRegistry: fixtureTree.compiledClassRegistryFor(new Map([["PurgeReportsJob", ScannedPurgeReportsJob]])),
        });
        const manager = queueManagerOver(container);

        expect(await pushFailure(manager, PurgeReportsJob)).toMatchObject({ reason: "unscanned", role: "job" });

        manager.close();

        expect(await pushFailure(manager, ScannedPurgeReportsJob)).toBeInstanceOf(QueueClosedError);
    });
});

describe("QueueManager.pushListener(): the classes a delivery's keys load must be the classes queued", () =>
{
    test("in development, a listener class that only shares a scanned listener's name is refused as unscanned, as a listener", async () =>
    {
        const container = fixtureTree.createContainer();

        expect(container.placementOf(NotifyAuditors)).toMatchObject({ outcome: "placed" });

        const failure = await deliveryFailure(queueManagerOver(container), NotifyAuditors, new ScannedReportsPurgedEvent(3));

        expect(failure).toBeInstanceOf(InvalidJobClassError);
        expect(failure).toMatchObject({ className: "NotifyAuditors", reason: "unscanned", role: "listener" });
    });

    test("in development, an event class that only shares a scanned event's name is refused as unscanned, as an event", async () =>
    {
        const container = fixtureTree.createContainer();

        expect(container.placementOf(ReportsPurgedEvent)).toMatchObject({ outcome: "placed" });

        const failure = await deliveryFailure(queueManagerOver(container), ScannedNotifyAuditors, new ReportsPurgedEvent(3));

        expect(failure).toBeInstanceOf(InvalidJobClassError);
        expect(failure).toMatchObject({ className: "ReportsPurgedEvent", reason: "unscanned", role: "event" });
    });

    test("the classes are judged before the queue's state, so a look-alike delivered on a closed queue is still refused", async () =>
    {
        const manager = queueManagerOver(fixtureTree.createContainer());

        manager.close();

        expect(await deliveryFailure(manager, NotifyAuditors, new ScannedReportsPurgedEvent(3)))
            .toMatchObject({ reason: "unscanned", role: "listener" });
        expect(await deliveryFailure(manager, ScannedNotifyAuditors, new ReportsPurgedEvent(3)))
            .toMatchObject({ reason: "unscanned", role: "event" });
    });

    test("the scanned listener and event pass, and the delivery goes on to its next check", async () =>
    {
        const manager = queueManagerOver(fixtureTree.createContainer());

        manager.close();

        expect(await deliveryFailure(manager, ScannedNotifyAuditors, new ScannedReportsPurgedEvent(3))).toBeInstanceOf(QueueClosedError);
    });
});
