import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { setGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { DomainEventReleaser } from "@voltis/modules/Database/Orm/UnitOfWork/DomainEventReleaser";
import { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { UnitOfWorkGateway } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { ValueObject } from "@voltis/modules/Domain/ValueObject";
import { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { EventDispatcherWiringError } from "@voltis/modules/Events/Errors/EventDispatcherWiringError";
import { EventPayloadError } from "@voltis/modules/Events/Errors/EventPayloadError";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import { QueuedDomainEventError } from "@voltis/modules/Events/Errors/QueuedDomainEventError";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { QueueOptionInvalidError } from "@voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { UnknownQueueConnectionError } from "@voltis/modules/Queue/Errors/UnknownQueueConnectionError";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { AuditNoteRepository, BasketRenamed, BasketRepository } from "@voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { ListenerRegistrationWindow } from "@voltis/modules/Events/ListenerRegistrationWindow";
import type { QueuedListenerQueue } from "@voltis/modules/Events/Types/QueuedListenerQueue";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { AccountEvent } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Events/AccountEvent";
import { AccountNotedEvent } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Events/AccountNotedEvent";
import { AccountOpenedEvent } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Events/AccountOpenedEvent";
import { AuditEveryEvent } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Listeners/AuditEveryEvent";
import { CalendarDelayedListener } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Listeners/CalendarDelayedListener";
import { hiddenQueuedListenerClass } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Listeners/HiddenQueuedListener";
import { RecordInlineDelivery } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Listeners/RecordInlineDelivery";
import { RecordQueuedDelivery } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Listeners/RecordQueuedDelivery";
import { UnknownConnectionListener } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Listeners/UnknownConnectionListener";
import { DeliveryJournal } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Services/DeliveryJournal";
import type { JournalledDelivery } from "../fixtures/queued-listeners-app/modules/Accounts/Application/Services/DeliveryJournal";
import { AccountClosed } from "../fixtures/queued-listeners-app/modules/Accounts/Domain/Events/AccountClosed";

/**
 * Queued listeners, with the event dispatcher connected to a real queue
 * manager on the sync driver, as the Queue module connects it at boot,
 * over the scanned classes of a fixture app.
 *
 * A listener declaring `queued = true` is registered as a kind of its
 * own, and checked against the queue as it is registered, so a mistake
 * fails the boot. Its turn in a dispatch queues one delivery, which the
 * sync driver runs at once, in a job frame of its own, with the event
 * rebuilt from what the queue carried.
 *
 * An event that has listeners is checked before any of them runs: for
 * an object the ORM handed out, and, when a listener is queued, for a
 * domain event and for what the queue could not carry, so no listener
 * of an event that would be refused runs, not even one registered
 * before the queued one. A commit's declared events and the domain
 * events of the aggregates it writes are checked before it sends any
 * SQL, and a declared event again as its delivery starts.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-listeners-app", import.meta.url));

/** The module the registrations are made for, named in their refusals. */
const MODULE_LABEL = "modules/Accounts/AccountsModule.ts";

/** One sync connection, the app's default, as a new app ships it. */
const SYNC_QUEUE_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
    },
};

/** An Instant with milliseconds, so a rebuilt one shows it kept them. */
const OPENED_AT: Instant = Instant.fromIso("2026-11-11T10:15:30.123Z");

/** A value object, which a queued event cannot carry: it is a class instance. */
class Money extends ValueObject<{ readonly amount: number; readonly currency: string }>
{
    public static of(amount: number, currency: string): Money
    {
        return new Money({ amount: amount, currency: currency });
    }
}

/** An account event declared outside the scanned tree, so a worker could not find its class again. */
class LocallyDeclaredAccountEvent extends AccountEvent {}

/** One of the framework's own events, as a framework module declares it. */
class ProfileStoredEvent extends FrameworkEvent {}

/** An application event nothing in these cases listens to. */
class AuditTrailEvent extends ApplicationEvent
{
    public constructor(public readonly detail: unknown)
    {
        super();
    }
}

/** A registration window over a dispatcher connected to the queue, with the module's registrar. */
type OpenRegistration = {
    readonly dispatcher: EventDispatcher;
    readonly window: ListenerRegistrationWindow;
    readonly events: EventRegistrar;
};

let fixtureTree: ScannedFixtureTree;

const boundDatabases: FakeOrmDatabase[] = [];

let restoreLogger: () => void = () => {};

let logTransport: CapturingTransport;

/**
 * The queue as the Queue module hands it to the dispatcher, through
 * `connectQueuedDelivery()`, over `queueManager`.
 */
function queuedListenerQueueOver(queueManager: QueueManager): QueuedListenerQueue
{
    return {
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
    };
}

/** A queue manager over `container` with only the sync connection, its job kernel connected. */
function syncQueueManagerOver(container: ServiceContainer): QueueManager
{
    const queueManager = new QueueManager(QueueSettings.fromConfig(SYNC_QUEUE_CONFIG, false, null), container, new FrameworkJobRegistry());

    queueManager.connectJobKernel(JobKernelHarness.kernelOver(container));

    return queueManager;
}

/**
 * A dispatcher over a fresh container of the fixture's scan, connected to
 * a sync queue as the Queue module connects it, its registration window
 * opened as the boot opens it before any `events()` hook runs.
 */
function openConnectedRegistration(): OpenRegistration
{
    const container = fixtureTree.createContainer();
    const dispatcher = new EventDispatcher(container);

    dispatcher.connectQueuedDelivery(queuedListenerQueueOver(syncQueueManagerOver(container)));

    const window = dispatcher.openRegistration();

    return { dispatcher: dispatcher, window: window, events: window.registrarFor(MODULE_LABEL) };
}

/** A connected dispatcher whose listeners `register` registers, its window closed, as a boot leaves it. */
function connectedDispatcher(register: (events: EventRegistrar) => void): EventDispatcher
{
    const { dispatcher, window, events } = openConnectedRegistration();

    register(events);
    window.close();

    return dispatcher;
}

/** The refusal registering what `register` registers meets, as the boot would meet it. */
function registrationRefusal(register: (events: EventRegistrar) => void): ListenerRegistrationError
{
    return FailureCapture.thrown(() => connectedDispatcher(register), ListenerRegistrationError);
}

/** Dispatches `event` from inside a request, as a controller or a handler would. */
async function dispatchInRequest(dispatcher: EventDispatcher, event: DispatchableEvent): Promise<void>
{
    await runInTestRequestScope(async () =>
    {
        await dispatcher.dispatch(event);
    });
}

/** The one delivery `listenerName` journalled; fails when it journalled none or several. */
function onlyDeliveryTo(listenerName: string): JournalledDelivery
{
    const deliveries = DeliveryJournal.deliveries().filter((delivery) => delivery.listenerName === listenerName);

    expect(deliveries).toHaveLength(1);

    return deliveries[0] as JournalledDelivery;
}

/**
 * A fake database holding audit notes and baskets, whose unit of work
 * delivers through `dispatcher`, bound to the slots the repositories
 * and the commit methods read. A delivery that fails once a commit has
 * stood is thrown, so a case reads it off the commit.
 */
function bindUnitOfWorkOver(dispatcher: EventDispatcher): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("audit_notes", [])
        .hold("baskets", [{ id: 1, label: "weekly", deleted_at: null }])
        .hold("basket_items", []);

    setGlobalUnitOfWorkEngine(new UnitOfWorkEngine(
        UnitOfWorkSettings.fromConfig(undefined, { afterCommitHookFailure: AfterCommitHookFailureMode.Throw }, false),
        database.container,
        new DomainEventReleaser(dispatcher.connectUnitOfWork())
    ));
    boundDatabases.push(database);

    return database;
}

/** A dispatcher whose account notes reach an inline listener, then a queued one, and the unit of work over it. */
function noteListenersWithUnitOfWork(): FakeOrmDatabase
{
    return bindUnitOfWorkOver(connectedDispatcher((events) =>
    {
        events.listen(AccountNotedEvent, [RecordInlineDelivery, RecordQueuedDelivery]);
    }));
}

beforeAll(async () =>
{
    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
});

beforeEach(() =>
{
    const capture = installCapturingLogger();

    restoreLogger = capture.restore;
    logTransport = capture.transport;
    DeliveryJournal.clear();
});

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    restoreLogger();
    DeliveryJournal.clear();
});

describe("registering a queued listener, as a module's events() hook does at boot", () =>
{
    test("the same queued listener twice for one event class is refused as duplicate-listener, as an inline one is, and the first registration is kept", async () =>
    {
        const { dispatcher, window, events } = openConnectedRegistration();

        events.listen(AccountOpenedEvent, RecordQueuedDelivery);

        const refusal = FailureCapture.thrown(() => events.listen(AccountOpenedEvent, RecordQueuedDelivery), ListenerRegistrationError);

        window.close();
        await dispatchInRequest(dispatcher, new AccountOpenedEvent("acc-1", OPENED_AT, []));

        expect(refusal.reason).toBe("duplicate-listener");
        expect(refusal.message).toContain("RecordQueuedDelivery is already registered for AccountOpenedEvent");
        expect(DeliveryJournal.listenerNames()).toEqual(["RecordQueuedDelivery"]);
    });

    test("a queued listener for a domain event fails the boot as queued-domain-event, naming both", () =>
    {
        const refusal = registrationRefusal((events) =>
        {
            events.listen(AccountClosed, RecordQueuedDelivery);
        });

        expect([refusal.reason, refusal.moduleLabel]).toEqual(["queued-domain-event", MODULE_LABEL]);
        expect(refusal.message).toContain("RecordQueuedDelivery is a queued listener, and AccountClosed is a domain event");
    });

    test("an unexported queued listener fails the boot as unqueueable-listener, its cause the queue's refusal of a class a build would not register", () =>
    {
        const refusal = registrationRefusal((events) =>
        {
            events.listen(AccountOpenedEvent, hiddenQueuedListenerClass());
        });
        const queueRefusal = refusal.cause as InvalidJobClassError;

        expect(refusal.reason).toBe("unqueueable-listener");
        expect(queueRefusal).toBeInstanceOf(InvalidJobClassError);
        expect([queueRefusal.className, queueRefusal.reason, queueRefusal.role]).toEqual(["HiddenQueuedListener", "unexported", "listener"]);
        expect(refusal.message).toContain("HiddenQueuedListener is a queued listener the queue refused: 'HiddenQueuedListener' cannot run as a queued listener");
        expect(refusal.message).toContain("Declare it as `export class HiddenQueuedListener`");
    });

    test("a queued listener whose delay is a calendar unit fails the boot as unqueueable-listener, its cause the queue's refusal of that option", () =>
    {
        const refusal = registrationRefusal((events) =>
        {
            events.listen(AccountOpenedEvent, CalendarDelayedListener);
        });
        const queueRefusal = refusal.cause as QueueOptionInvalidError;

        expect(refusal.reason).toBe("unqueueable-listener");
        expect(queueRefusal).toBeInstanceOf(QueueOptionInvalidError);
        expect([queueRefusal.className, queueRefusal.kind, queueRefusal.option]).toEqual(["CalendarDelayedListener", "listener", "delay"]);
        expect(refusal.message).toContain("its 'delay' option (declared on its class) must be a Duration of a fixed length, so not months or years");
    });

    test("a queued listener naming a connection the app does not declare fails the boot as unqueueable-listener, its cause listing the connections it does", () =>
    {
        const refusal = registrationRefusal((events) =>
        {
            events.listen(AccountOpenedEvent, UnknownConnectionListener);
        });
        const queueRefusal = refusal.cause as UnknownQueueConnectionError;

        expect(refusal.reason).toBe("unqueueable-listener");
        expect(queueRefusal).toBeInstanceOf(UnknownQueueConnectionError);
        expect([queueRefusal.connectionName, queueRefusal.configuredConnectionNames]).toEqual(["nowhere", ["sync"]]);
    });
});

describe("queued listeners and framework events, which are never queued", () =>
{
    test("a queued listener registered for a framework event's own class fails the boot as queued-framework-event, naming both", () =>
    {
        const refusal = registrationRefusal((events) =>
        {
            events.listen(ProfileStoredEvent, RecordQueuedDelivery);
        });

        expect(refusal.reason).toBe("queued-framework-event");
        expect(refusal.message).toContain("RecordQueuedDelivery is a queued listener, and ProfileStoredEvent is a framework event");
    });

    test("a queued listener a framework event reaches through a class it extends is left out of its delivery, logged once per event class, while its other listeners run and application events still reach it", async () =>
    {
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(DispatchableEvent, AuditEveryEvent);
            events.listen(ProfileStoredEvent, RecordInlineDelivery);
        });
        const frameworkEvents = dispatcher.connectFrameworkEvents();

        await runInTestRequestScope(async () =>
        {
            await frameworkEvents.dispatch(new ProfileStoredEvent());
            await frameworkEvents.dispatch(new ProfileStoredEvent());
        });

        expect(DeliveryJournal.listenerNames()).toEqual(["RecordInlineDelivery", "RecordInlineDelivery"]);

        const warnings = (await recordsCapturedOnChannel(logTransport, "Events")).filter((record) => record.levelName === "WARN");

        expect(warnings.map((record) => [record.context["event"], record.context["queuedListeners"]])).toEqual([["ProfileStoredEvent", ["AuditEveryEvent"]]]);
        expect(warnings[0]?.message).toContain("a framework event is never queued");

        await dispatchInRequest(dispatcher, new AccountOpenedEvent("acc-1", OPENED_AT, []));

        expect(DeliveryJournal.listenerNames()).toEqual(["RecordInlineDelivery", "RecordInlineDelivery", "AuditEveryEvent"]);
    });
});

describe("connectQueuedDelivery(), the seam the Queue module connects at boot", () =>
{
    test("is connected once: a second call is refused as queued-delivery-already-connected, and the first queue still delivers", async () =>
    {
        const { dispatcher, window, events } = openConnectedRegistration();
        const secondQueue = syncQueueManagerOver(fixtureTree.createContainer());

        const refusal = FailureCapture.thrown(() => dispatcher.connectQueuedDelivery(queuedListenerQueueOver(secondQueue)), EventDispatcherWiringError);

        events.listen(AccountOpenedEvent, RecordQueuedDelivery);
        window.close();
        await dispatchInRequest(dispatcher, new AccountOpenedEvent("acc-1", OPENED_AT, []));

        expect(refusal.reason).toBe("queued-delivery-already-connected");
        expect(DeliveryJournal.listenerNames()).toEqual(["RecordQueuedDelivery"]);
    });

    test("left unconnected, as in an app booted without the Queue module, a queued listener fails the boot as no-queued-delivery, while an inline one registers", () =>
    {
        const dispatcher = new EventDispatcher(fixtureTree.createContainer());
        const window = dispatcher.openRegistration();
        const events = window.registrarFor(MODULE_LABEL);

        events.listen(AccountOpenedEvent, RecordInlineDelivery);

        const refusal = FailureCapture.thrown(() => events.listen(AccountOpenedEvent, RecordQueuedDelivery), ListenerRegistrationError);

        expect(refusal.reason).toBe("no-queued-delivery");
        expect(refusal.message).toContain("RecordQueuedDelivery is a queued listener, but this application booted without the Queue framework module");
        expect(dispatcher.hasListeners(AccountOpenedEvent)).toBe(true);
    });
});

describe("under the sync driver, a queued listener's turn queues a delivery that runs at once", () =>
{
    test("it runs during the dispatch, after the inline listener registered before it: the inline one in the caller's frame, the queued one in a JOB frame of its own, named for the listener", async () =>
    {
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(AccountOpenedEvent, [RecordInlineDelivery, RecordQueuedDelivery]);
        });
        let callersFrame: RequestScopeFrame | null = null;

        await runInTestRequestScope(async () =>
        {
            callersFrame = RequestScope.currentFrame();
            await dispatcher.dispatch(new AccountOpenedEvent("acc-1", OPENED_AT, []));
        });

        const inlineFrame = onlyDeliveryTo("RecordInlineDelivery").frame;
        const queuedFrame = onlyDeliveryTo("RecordQueuedDelivery").frame;
        const jobContext = queuedFrame?.channelContext as JobContext | undefined;

        expect(DeliveryJournal.listenerNames()).toEqual(["RecordInlineDelivery", "RecordQueuedDelivery"]);
        expect(inlineFrame).not.toBeNull();
        expect(inlineFrame).toBe(callersFrame);
        expect(queuedFrame?.channel).toBe(RequestScopeChannel.JOB);
        // A clean async context: the job's frame is not opened inside the caller's.
        expect(queuedFrame?.parentFrame).toBeNull();
        expect(jobContext?.jobName).toBe("RecordQueuedDelivery");
    });

    test("the event it hears is rebuilt from what the queue carried: its class, eventId and occurredAt, an Instant field to the millisecond, its plain data, and a working getter, never the dispatched object", async () =>
    {
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(AccountOpenedEvent, [RecordInlineDelivery, RecordQueuedDelivery]);
        });
        const dispatched = new AccountOpenedEvent("acc-7", OPENED_AT, ["vip", "trial"]);

        await dispatchInRequest(dispatcher, dispatched);

        const rebuilt = onlyDeliveryTo("RecordQueuedDelivery").event as AccountOpenedEvent;

        expect(onlyDeliveryTo("RecordInlineDelivery").event).toBe(dispatched);
        expect(rebuilt).not.toBe(dispatched);
        expect(rebuilt).toBeInstanceOf(AccountOpenedEvent);
        expect(rebuilt.eventId).toBe(dispatched.eventId);
        expect(rebuilt.occurredAt).toBeInstanceOf(Instant);
        expect(rebuilt.occurredAt.equals(dispatched.occurredAt)).toBe(true);
        expect(rebuilt.openedAt).toBeInstanceOf(Instant);
        expect(rebuilt.openedAt.toEpochMilliseconds()).toBe(OPENED_AT.toEpochMilliseconds());
        expect([rebuilt.accountId, rebuilt.tags]).toEqual(["acc-7", ["vip", "trial"]]);
        expect(rebuilt.summary).toBe("Account acc-7 opened with 2 tags");
    });
});

describe("an event with listeners is checked before any of them runs", () =>
{
    test("an event holding a row is refused with EventPayloadError, naming the event and the field, and neither the inline listener registered first nor the queued one runs", async () =>
    {
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(AccountNotedEvent, [RecordInlineDelivery, RecordQueuedDelivery]);
        });
        const database = bindUnitOfWorkOver(dispatcher);

        const refusal = await FailureCapture.rejection(async () => await runInTestRequestScope(async () =>
        {
            const row = new AuditNoteRepository().make({ body: "drafted" });

            await dispatcher.dispatch(new AccountNotedEvent({ author: row }));
        }), EventPayloadError);

        expect([refusal.eventName, refusal.fieldPath]).toEqual(["AccountNotedEvent", "detail.author"]);
        expect(refusal.message).toStartWith("AccountNotedEvent.detail.author holds an object the ORM handed out");
        expect(DeliveryJournal.listenerNames()).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    test("a domain event reaching a queued listener registered for an ancestor is refused at its release with QueuedDomainEventError, before the inline listener registered first runs, while an application event still reaches that listener", async () =>
    {
        const heardByInlineClosure: DispatchableEvent[] = [];
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(AccountClosed, (event) =>
            {
                heardByInlineClosure.push(event);
            });
            events.listen(DispatchableEvent, AuditEveryEvent);
        });
        const delivery = dispatcher.connectUnitOfWork();

        const refusal = await FailureCapture.rejection(() => delivery.releaseDomainEvent(new AccountClosed("acc-1")), QueuedDomainEventError);

        expect([refusal.eventName, refusal.listenerName]).toEqual(["AccountClosed", "AuditEveryEvent"]);
        expect(heardByInlineClosure).toEqual([]);
        expect(DeliveryJournal.listenerNames()).toEqual([]);

        await dispatchInRequest(dispatcher, new AccountOpenedEvent("acc-2", OPENED_AT, []));

        expect(DeliveryJournal.listenerNames()).toEqual(["AuditEveryEvent"]);
    });

    test("an event holding a value object, bound for a queued listener, is refused by the queue's dry run of its encoding, in the listener's words, before the inline listener registered first runs", async () =>
    {
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(AccountNotedEvent, [RecordInlineDelivery, RecordQueuedDelivery]);
        });

        const refusal = await FailureCapture.rejection(() => dispatchInRequest(dispatcher, new AccountNotedEvent(Money.of(1250, "GBP"))), JobPayloadError);

        expect([refusal.path, refusal.reason, refusal.kind]).toEqual(["AccountNotedEvent.detail", "class-instance", "listener"]);
        expect(refusal.message).toStartWith("An event queued for a listener cannot carry AccountNotedEvent.detail: it is a class instance.");
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });

    test("an event holding a cycle, bound for a queued listener, is refused as a cycle: the guard's walk over it ends, and the queue names the field that refers back", async () =>
    {
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(AccountNotedEvent, [RecordInlineDelivery, RecordQueuedDelivery]);
        });
        const looping: Record<string, unknown> = { label: "loop" };

        looping["self"] = looping;

        const refusal = await FailureCapture.rejection(() => dispatchInRequest(dispatcher, new AccountNotedEvent(looping)), JobPayloadError);

        expect([refusal.path, refusal.reason]).toEqual(["AccountNotedEvent.detail.self", "cycle"]);
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });

    test("an event of a class a worker could not find again is refused with the queue's InvalidJobClassError for the event, before the inline listener registered for its own class runs", async () =>
    {
        const heardByInlineClosure: DispatchableEvent[] = [];
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(LocallyDeclaredAccountEvent, (event) =>
            {
                heardByInlineClosure.push(event);
            });
            events.listen(AccountEvent, RecordQueuedDelivery);
        });

        const refusal = await FailureCapture.rejection(() => dispatchInRequest(dispatcher, new LocallyDeclaredAccountEvent()), InvalidJobClassError);

        expect([refusal.className, refusal.reason, refusal.role]).toEqual(["LocallyDeclaredAccountEvent", "unscanned", "event"]);
        expect(heardByInlineClosure).toEqual([]);
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });

    test("an event whose listeners all run inline is never encoded for the queue: a value object reaches them", async () =>
    {
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(AccountNotedEvent, RecordInlineDelivery);
        });
        const withValueObject = new AccountNotedEvent(Money.of(1250, "GBP"));

        await dispatchInRequest(dispatcher, withValueObject);

        expect(onlyDeliveryTo("RecordInlineDelivery").event).toBe(withValueObject);
    });

    test("an event nothing listens to is never looked at: a row in it passes, and a getter on it never runs", async () =>
    {
        const dispatcher = connectedDispatcher((events) =>
        {
            events.listen(AccountOpenedEvent, RecordQueuedDelivery);
        });
        let getterCalls = 0;

        bindUnitOfWorkOver(dispatcher);

        await runInTestRequestScope(async () =>
        {
            const unheard = new AccountNotedEvent({ author: new AuditNoteRepository().make({ body: "drafted" }) });

            Object.defineProperty(unheard, "summary", {
                enumerable: true,
                get: function(): string
                {
                    getterCalls += 1;

                    return "never read";
                },
            });

            await dispatcher.dispatch(unheard);
        });

        expect(getterCalls).toBe(0);
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });
});

describe("a commit's declared events are checked before it sends any SQL", () =>
{
    test("commit({ events }) refuses an event holding a row with EventPayloadError, the staged write never sent", async () =>
    {
        const database = noteListenersWithUnitOfWork();

        const refusal = await FailureCapture.rejection(async () => await runInTestRequestScope(async () =>
        {
            const notes = new AuditNoteRepository();
            const staged = notes.make({ body: "staged" });

            notes.stage(staged);
            await UnitOfWorkGateway.commit({ events: [new AccountNotedEvent({ author: notes.make({ body: "author" }) })] });
        }), EventPayloadError);

        expect([refusal.eventName, refusal.fieldPath]).toEqual(["AccountNotedEvent", "detail.author"]);
        expect(database.statements()).toEqual([]);
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });

    test("commit({ events }) refuses an event a queued listener of its class could not receive with the queue's JobPayloadError, the staged write never sent", async () =>
    {
        const database = noteListenersWithUnitOfWork();

        const refusal = await FailureCapture.rejection(async () => await runInTestRequestScope(async () =>
        {
            const notes = new AuditNoteRepository();

            notes.stage(notes.make({ body: "staged" }));
            await UnitOfWorkGateway.commit({ events: [new AccountNotedEvent(Money.of(1250, "GBP"))] });
        }), JobPayloadError);

        expect([refusal.path, refusal.reason, refusal.kind]).toEqual(["AccountNotedEvent.detail", "class-instance", "listener"]);
        expect(database.statements()).toEqual([]);
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });

    test("a declared event nothing listens to is not looked at, so the commit writes, though a row is in it", async () =>
    {
        const database = noteListenersWithUnitOfWork();

        await runInTestRequestScope(async () =>
        {
            const notes = new AuditNoteRepository();

            notes.stage(notes.make({ body: "staged" }));
            await UnitOfWorkGateway.commit({ events: [new AuditTrailEvent({ author: notes.make({ body: "author" }) })] });
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toStartWith("insert into \"audit_notes\"");
    });

    test("a declared event is checked again as its delivery starts: a row put into it while the commit's INSERT is answered is refused then, the INSERT standing and no listener running", async () =>
    {
        // Deliberately walked twice: an event is not frozen, so code can
        // put a row into it between the check before the SQL and the
        // delivery, and only the second check sees it.
        const database = noteListenersWithUnitOfWork();
        const detail: { author: object | null } = { author: null };

        const hookFailure = await FailureCapture.rejection(async () => await runInTestRequestScope(async () =>
        {
            const notes = new AuditNoteRepository();
            const lateAuthor = notes.make({ body: "late author" });

            notes.stage(notes.make({ body: "staged" }));
            database.whileAnsweringNextStatementContaining("insert into", () =>
            {
                detail.author = lateAuthor;
            });
            await UnitOfWorkGateway.commit({ events: [new AccountNotedEvent(detail)] });
        }), AfterCommitHookError);
        const deliveryRefusal = hookFailure.cause as EventPayloadError;

        expect(deliveryRefusal).toBeInstanceOf(EventPayloadError);
        expect(deliveryRefusal.fieldPath).toBe("detail.author");
        expect(database.writeStatements()).toHaveLength(1);
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });

    test("outside any request scope, every declared event is checked before any is delivered: with a row in the second, the first, which is clean, reaches no listener either", async () =>
    {
        noteListenersWithUnitOfWork();

        const rowOfAnEndedRequest = await runInTestRequestScope(() => new AuditNoteRepository().make({ body: "author" }));

        const refusal = await FailureCapture.rejection(() => UnitOfWorkGateway.commit({
            events: [new AccountNotedEvent("clean"), new AccountNotedEvent({ author: rowOfAnEndedRequest })],
        }), EventPayloadError);

        expect(refusal.fieldPath).toBe("detail.author");
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });
});

describe("the domain events a commit would release are checked before it sends any SQL", () =>
{
    test("a commit staging an aggregate whose domain event holds a row is refused with EventPayloadError, through requireReleasable() at capture, and its listener never runs", async () =>
    {
        const heardRenames: string[] = [];
        const database = bindUnitOfWorkOver(connectedDispatcher((events) =>
        {
            events.listen(BasketRenamed, (event) =>
            {
                heardRenames.push(event.label);
            });
        }));
        let statementsBeforeTheCommit = -1;

        const refusal = await FailureCapture.rejection(async () => await runInTestRequestScope(async () =>
        {
            const baskets = new BasketRepository();
            const basket = await baskets.findOrFail(1);

            Object.assign(basket.rename("monthly"), { requestedBy: new AuditNoteRepository().make({ body: "requester" }) });
            baskets.stage(basket);
            statementsBeforeTheCommit = database.statements().length;
            await UnitOfWorkGateway.commit();
        }), EventPayloadError);

        expect([refusal.eventName, refusal.fieldPath]).toEqual(["BasketRenamed", "requestedBy"]);
        expect(database.statements()).toHaveLength(statementsBeforeTheCommit);
        expect(database.writeStatements()).toEqual([]);
        expect(heardRenames).toEqual([]);
    });

    // Regression: the check at capture ran the payload guard alone, so the
    // commit's write stood, and the domain event was refused at its release,
    // after the COMMIT, where the default afterCommitHookFailure only logs.
    test("a commit staging an aggregate whose domain event reaches a queued listener registered for an ancestor is refused with QueuedDomainEventError at capture, and writes nothing", async () =>
    {
        const heardRenames: string[] = [];
        const database = bindUnitOfWorkOver(connectedDispatcher((events) =>
        {
            events.listen(BasketRenamed, (event) =>
            {
                heardRenames.push(event.label);
            });
            events.listen(DispatchableEvent, AuditEveryEvent);
        }));
        let statementsBeforeTheCommit = -1;

        const refusal = await FailureCapture.rejection(async () => await runInTestRequestScope(async () =>
        {
            const baskets = new BasketRepository();
            const basket = await baskets.findOrFail(1);

            basket.rename("monthly");
            baskets.stage(basket);
            statementsBeforeTheCommit = database.statements().length;
            await UnitOfWorkGateway.commit();
        }), QueuedDomainEventError);

        expect([refusal.eventName, refusal.listenerName]).toEqual(["BasketRenamed", "AuditEveryEvent"]);
        expect(database.statements()).toHaveLength(statementsBeforeTheCommit);
        expect(database.writeStatements()).toEqual([]);
        expect(heardRenames).toEqual([]);
        expect(DeliveryJournal.listenerNames()).toEqual([]);
    });

    test("a domain event no listener hears is not looked at as its commit is planned, so a commit holding one is never refused for it", async () =>
    {
        const database = bindUnitOfWorkOver(connectedDispatcher(() => {}));

        await runInTestRequestScope(async () =>
        {
            const baskets = new BasketRepository();
            const basket = await baskets.findOrFail(1);

            Object.assign(basket.rename("monthly"), { requestedBy: new AuditNoteRepository().make({ body: "requester" }) });
            baskets.stage(basket);
            await UnitOfWorkGateway.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
    });
});
