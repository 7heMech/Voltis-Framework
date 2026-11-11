import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { ValueObject } from "@voltis/modules/Domain/ValueObject";
import { EventPayloadGuard } from "@voltis/modules/Events/Internal/EventPayloadGuard";
import { resetGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { AuditNoteRepository, Basket } from "@voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { EventPayloadInspection } from "@voltis/modules/Events/Types/EventPayloadInspection";

/**
 * The guard that keeps an object the ORM handed out — a row, an entity,
 * or a document or collection read off one — out of an event, since an
 * event can be read outside the request that owns such an object: by a
 * queued listener on a worker, or after the request has ended.
 *
 * It walks an event's own data properties, through arrays, plain
 * objects, class instances, errors, and the keys, values and members of
 * `Map`s and `Set`s, once per object, depth first in the order the
 * fields are declared, so it names the first field holding such an
 * object. It runs no getter, skips bytes and functions, writes a key
 * that may be data as a placeholder, and stops at a fixed number of
 * objects, answering `limit-reached` rather than `clean`. The objects it
 * looks for are real ones, read and built through a fake database.
 */

/** What the ORM hands out inside one request, for the cases to hide inside events. */
type HandedOutObjects = {
    /** A row a repository read: audit note 1. */
    readonly firstNote: object;

    /** Another row the same repository read: audit note 2. */
    readonly secondNote: object;

    /** A new row `make()` built, not yet written. */
    readonly newNote: object;

    /** An aggregate built inside the request. */
    readonly basket: Basket;

    /** The list of items read off that aggregate. */
    readonly basketItems: readonly object[];
};

/** A value object, which is plain to the guard: it is not something the ORM hands out. */
class Money extends ValueObject<{ readonly amount: number; readonly currency: string }>
{
    public static of(amount: number, currency: string): Money
    {
        return new Money({ amount: amount, currency: currency });
    }
}

/** An address a class instance holds, so the walk goes through instances' own fields. */
class ShippingAddress
{
    public constructor(
        public readonly street: string,
        public readonly confirmedBy: unknown
    ) {}
}

/** An event holding whatever a case puts in it, for the cases that dispatch. */
class NoteRecordedEvent extends ApplicationEvent
{
    public constructor(public readonly detail: unknown)
    {
        super();
    }
}

let fakeDatabase: FakeOrmDatabase;

const restoreLoggers: (() => void)[] = [];

/**
 * Runs `work` inside a request, with what the ORM hands out there: two
 * rows read, a row made, an entity built and a collection read off it.
 */
async function inRequestWithHandedOutObjects<ResultType>(work: (handedOut: HandedOutObjects) => ResultType): Promise<Awaited<ResultType>>
{
    return await runInTestRequestScope(async () =>
    {
        const notes = new AuditNoteRepository();
        const basket = Basket.create("weekly");

        return await work({
            firstNote: await notes.findOrFail(1),
            secondNote: await notes.findOrFail(2),
            newNote: notes.make({ body: "drafted" }),
            basket: basket,
            basketItems: basket.getItems(),
        });
    });
}

/** The answer for an event holding `row` at the path the case expects. */
function foundAt(fieldPath: string): EventPayloadInspection
{
    return { outcome: "request-owned", fieldPath: fieldPath };
}

/** `count` distinct empty objects, each one more for the walk to visit. */
function distinctObjects(count: number): readonly object[]
{
    return Array.from({ length: count }, () => ({}));
}

/** A capturing logger at debug level, restored after the case. */
function captureLogsAtDebug(): CapturingTransport
{
    const capture = installCapturingLogger();

    restoreLoggers.push(capture.restore);
    log().setLevel(LogLevel.DEBUG);

    return capture.transport;
}

beforeAll(() =>
{
    fakeDatabase = FakeOrmDatabase.bind().hold("audit_notes", [
        { id: 1, body: "first" },
        { id: 2, body: "second" },
    ]);
});

afterAll(async () =>
{
    await fakeDatabase.release();
});

afterEach(() =>
{
    for (const restore of restoreLoggers.splice(0))
    {
        restore();
    }
});

describe("what the guard finds", () =>
{
    test("a row a repository read, held in a field, is found and named by the field", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) => EventPayloadGuard.inspect({ note: handedOut.firstNote }));

        expect(inspection).toEqual(foundAt("note"));
    });

    test("everything the ORM hands out is found: a row make() built, an entity built in the request, and a collection read off that entity", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) => [
            EventPayloadGuard.inspect({ draft: handedOut.newNote }),
            EventPayloadGuard.inspect({ basket: handedOut.basket }),
            EventPayloadGuard.inspect({ items: handedOut.basketItems }),
        ]);

        expect(inspections).toEqual([foundAt("draft"), foundAt("basket"), foundAt("items")]);
    });

    test("looking never throws, even from outside the request that owns the row, after that request has ended", async () =>
    {
        // Reading any other property of the row here would be refused
        // with RequestOwnedObjectError; the marker is answered unchecked.
        const rowOfAnEndedRequest = await inRequestWithHandedOutObjects((handedOut) => handedOut.firstNote);

        expect(EventPayloadGuard.inspect({ note: rowOfAnEndedRequest })).toEqual(foundAt("note"));
    });

    test("an entity built outside any request belongs to no request, so it carries no marker and passes", () =>
    {
        expect(EventPayloadGuard.inspect({ basket: Basket.create("spare") })).toEqual({ outcome: "clean" });
    });

    test("plain data, value objects and temporal values pass, however deeply they are nested", () =>
    {
        const inspection = EventPayloadGuard.inspect({
            orderId: 7,
            label: "weekly \u{1F642}",
            missing: null,
            total: Money.of(1250, "GBP"),
            placedAt: Instant.fromIso("2026-11-11T09:30:00.123Z"),
            deliverOn: LocalDate.of(2026, 11, 12),
            window: Duration.ofMinutes(30),
            lines: [{ sku: "A-1", quantities: [1, 2, 3] }, { sku: "B-2", quantities: [] }],
        });

        expect(inspection).toEqual({ outcome: "clean" });
    });
});

describe("the walk", () =>
{
    test("goes through nested plain objects and arrays, naming each step", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) => EventPayloadGuard.inspect({
            order: { lines: [{ product: "A" }, { product: "B" }, { product: handedOut.firstNote }] },
        }));

        expect(inspection).toEqual(foundAt("order.lines[2].product"));
    });

    test("goes through a class instance's own fields", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) => EventPayloadGuard.inspect({
            address: new ShippingAddress("1 High Street", handedOut.firstNote),
        }));

        expect(inspection).toEqual(foundAt("address.confirmedBy"));
    });

    test("goes through a Map's keys and values and a Set's members, naming which", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) => [
            EventPayloadGuard.inspect({ index: new Map<unknown, unknown>([[handedOut.firstNote, "first"]]) }),
            EventPayloadGuard.inspect({ index: new Map<unknown, unknown>([["first", handedOut.firstNote]]) }),
            EventPayloadGuard.inspect({ members: new Set<unknown>(["plain", handedOut.firstNote]) }),
        ]);

        expect(inspections).toEqual([foundAt("index[<map key>]"), foundAt("index[<map value>]"), foundAt("members[<set member>]")]);
    });

    test("a row inside a Set inside a Map inside an array is named by every step of its path", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) => EventPayloadGuard.inspect({
            detail: [1, new Map<string, unknown>([["k", { deep: new Set([handedOut.firstNote]) }]])],
        }));

        expect(inspection).toEqual(foundAt("detail[1][<map value>].deep[<set member>]"));
    });

    test("reads every own data property, a non-enumerable one included", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
        {
            const holder = { visible: "nothing here" };

            Object.defineProperty(holder, "hidden", { value: handedOut.firstNote, enumerable: false });

            return EventPayloadGuard.inspect({ holder: holder });
        });

        expect(inspection).toEqual(foundAt("holder.hidden"));
    });

    test("never runs a getter: a row behind one, even a getter that would throw, is not found, and the getter is never called", async () =>
    {
        let getterCalls = 0;

        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
        {
            const holder = {};

            Object.defineProperty(holder, "owner", {
                enumerable: true,
                get: function(): object
                {
                    getterCalls += 1;

                    return handedOut.firstNote;
                },
            });
            Object.defineProperty(holder, "explodes", {
                enumerable: true,
                get: function(): never
                {
                    getterCalls += 1;

                    throw new Error("a getter the guard ran");
                },
            });
            Object.defineProperty(holder, "writeOnly", {
                enumerable: true,
                set: function(_value: unknown): void
                {
                    getterCalls += 1;
                },
            });

            return EventPayloadGuard.inspect({ holder: holder });
        });

        expect(inspection).toEqual({ outcome: "clean" });
        expect(getterCalls).toBe(0);
    });

    test("reads own properties only: a row on an object's prototype is not part of it", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
            EventPayloadGuard.inspect({ child: Object.create({ inherited: handedOut.firstNote }) as object }));

        expect(inspection).toEqual({ outcome: "clean" });
    });

    test("an own __proto__ or constructor key is walked as the own field it is, never as the prototype", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) =>
            ["__proto__", "constructor"].map((dangerousKey) =>
            {
                const holder = {};

                Object.defineProperty(holder, dangerousKey, { value: handedOut.firstNote, enumerable: true });

                return EventPayloadGuard.inspect({ holder: holder });
            }));

        expect(inspections).toEqual([foundAt("holder.__proto__"), foundAt("holder.constructor")]);
    });

    test("looks at each object once: a cycle ends the walk, clean", () =>
    {
        const selfReferring: Record<string, unknown> = { name: "loop" };
        const left: Record<string, unknown> = {};
        const right: Record<string, unknown> = { back: left };

        selfReferring["self"] = selfReferring;
        left["next"] = right;

        expect(EventPayloadGuard.inspect({ selfReferring: selfReferring, pair: left })).toEqual({ outcome: "clean" });
    });

    test("an object two fields share is named by the first path that reached it", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
        {
            const shared = { owner: handedOut.firstNote };

            return EventPayloadGuard.inspect({ first: shared, second: shared });
        });

        expect(inspection).toEqual(foundAt("first.owner"));
    });

    test("the event itself counts as seen from the start, so a field pointing back at it is not walked again, and a row after that field is named by its own path", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
        {
            const event: Record<string, unknown> = {};

            event["self"] = event;
            event["owner"] = handedOut.firstNote;

            return EventPayloadGuard.inspect(event);
        });

        // Walked again through `self`, the row would be named `self.owner`.
        expect(inspection).toEqual(foundAt("owner"));
    });

    test("a real event's eventId and occurredAt are walked as fields and pass, and a field declared after them is reached", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) => EventPayloadGuard.inspect(new NoteRecordedEvent({ note: handedOut.firstNote })));

        expect(inspection).toEqual(foundAt("detail.note"));
    });

    test("does not go into bytes: an ArrayBuffer, a typed array, a DataView or a Buffer holding a row as a property is not looked into", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) =>
            [new ArrayBuffer(8), new Uint8Array(1_000_000), new DataView(new ArrayBuffer(4)), Buffer.from("bytes", "utf8")].map((bytes) =>
            {
                Object.defineProperty(bytes, "attachedRow", { value: handedOut.firstNote, enumerable: true });

                return EventPayloadGuard.inspect({ bytes: bytes });
            }));

        expect(inspections).toEqual([{ outcome: "clean" }, { outcome: "clean" }, { outcome: "clean" }, { outcome: "clean" }]);
    });

    test("skips functions: a row hung on a function, or on a class's static, is not looked at", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
        {
            const callback = (): void => {};

            class Formatter
            {
                public static lastFormatted: unknown = null;
            }

            Object.defineProperty(callback, "attachedRow", { value: handedOut.firstNote, enumerable: true });
            Formatter.lastFormatted = handedOut.secondNote;

            return EventPayloadGuard.inspect({ callback: callback, formatter: Formatter });
        });

        expect(inspection).toEqual({ outcome: "clean" });
    });
});

describe("the walk goes through errors", () =>
{
    // Regression: the walk once stopped at every Error, so a row a caught
    // failure carried reached the event unchecked.
    test("a row in an error's cause, two causes down, among an AggregateError's errors, and in an error's own field, each by its path", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) => [
            EventPayloadGuard.inspect({ failure: new Error("lookup failed", { cause: handedOut.firstNote }) }),
            EventPayloadGuard.inspect({ failure: new Error("outer", { cause: new Error("inner", { cause: handedOut.firstNote }) }) }),
            EventPayloadGuard.inspect({ failure: new AggregateError([new Error("first"), handedOut.firstNote], "several failed") }),
            EventPayloadGuard.inspect({ failure: Object.assign(new TypeError("bad input"), { offendingRow: handedOut.firstNote }) }),
        ]);

        expect(inspections).toEqual([
            foundAt("failure.cause"),
            foundAt("failure.cause.cause"),
            foundAt("failure.errors[1]"),
            foundAt("failure.offendingRow"),
        ]);
    });

    test("an error that is its own cause is walked once, and the walk ends clean", () =>
    {
        const selfCaused = new Error("loop");

        Object.defineProperty(selfCaused, "cause", { value: selfCaused, enumerable: false });

        expect(EventPayloadGuard.inspect({ failure: selfCaused })).toEqual({ outcome: "clean" });
    });

    test("an error's cause getter is never run, so the row it would return is not found", async () =>
    {
        let causeReads = 0;

        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
        {
            const failure = new Error("lazy cause");

            Object.defineProperty(failure, "cause", {
                get: function(): object
                {
                    causeReads += 1;

                    return handedOut.firstNote;
                },
            });

            return EventPayloadGuard.inspect({ failure: failure });
        });

        expect(inspection).toEqual({ outcome: "clean" });
        expect(causeReads).toBe(0);
    });

    test("an error with nothing but its message and stack is clean", () =>
    {
        expect(EventPayloadGuard.inspect({ failure: new RangeError("out of range") })).toEqual({ outcome: "clean" });
    });
});

describe("how a path names a key", () =>
{
    test("a key that is not a plain name may be data, so it is written [<key>], and the key never reaches the path", async () =>
    {
        const keysThatMayBeData = [
            "ada@example.com",
            "first name",
            "",
            "1st",
            "42",
            "élan",
            "\u{1F642}",
            "\x1B[2J",
            "a\x00b",
            "\uD800",
        ];

        const paths = await inRequestWithHandedOutObjects((handedOut) => keysThatMayBeData.map((key) =>
        {
            const inspection = EventPayloadGuard.inspect({ byKey: { [key]: handedOut.firstNote } });

            return inspection.outcome === "request-owned" ? inspection.fieldPath : inspection.outcome;
        }));

        expect(paths).toEqual(keysThatMayBeData.map(() => "byKey[<key>]"));
    });

    test("a numeric key on a plain object may be an id, so only a real array's index is written as one", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) => [
            EventPayloadGuard.inspect({ byId: { 1042: handedOut.firstNote } }),
            EventPayloadGuard.inspect({ list: ["a", handedOut.firstNote] }),
        ]);

        expect(inspections).toEqual([foundAt("byId[<key>]"), foundAt("list[1]")]);
    });

    test("an array's own property that is not a canonical index is a field, or a [<key>] when it is not a plain name", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) =>
        {
            const named: unknown[] = ["a"];
            const paddedIndex: unknown[] = ["a"];

            Object.defineProperty(named, "attachedRow", { value: handedOut.firstNote, enumerable: true });
            Object.defineProperty(paddedIndex, "01", { value: handedOut.firstNote, enumerable: true });

            return [EventPayloadGuard.inspect({ list: named }), EventPayloadGuard.inspect({ list: paddedIndex })];
        });

        expect(inspections).toEqual([foundAt("list.attachedRow"), foundAt("list[<key>]")]);
    });

    test("a sparse array's holes are skipped and the row's own index kept", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
        {
            const sparse: unknown[] = [];

            sparse[5] = handedOut.firstNote;

            return EventPayloadGuard.inspect({ list: sparse });
        });

        expect(inspection).toEqual(foundAt("list[5]"));
    });

    test("a symbol key is written [<symbol key>], never its description", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
            EventPayloadGuard.inspect({ holder: { [Symbol("session-token-7f3a")]: handedOut.firstNote } }));

        expect(inspection).toEqual(foundAt("holder[<symbol key>]"));
    });

    test("at the top of the event, a symbol key or a key that is not a plain name starts the path with its placeholder", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) => [
            EventPayloadGuard.inspect({ [Symbol("audit")]: handedOut.firstNote }),
            EventPayloadGuard.inspect({ "owner row": handedOut.firstNote }),
        ]);

        expect(inspections).toEqual([foundAt("[<symbol key>]"), foundAt("[<key>]")]);
    });
});

describe("of several such objects, the first in declared order is named", () =>
{
    test("depth first: the first field's nested row is named, not a later field's row nearer the top", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
            EventPayloadGuard.inspect({ first: { deep: [handedOut.firstNote] }, second: handedOut.secondNote }));

        expect(inspection).toEqual(foundAt("first.deep[0]"));
    });

    test("of two array elements holding rows, the earlier is named", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
            EventPayloadGuard.inspect({ list: [{ plain: 1 }, handedOut.firstNote, handedOut.secondNote] }));

        expect(inspection).toEqual(foundAt("list[1]"));
    });

    test("a Map's key comes before its value, and its entries in the order they were set", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) => [
            EventPayloadGuard.inspect({ index: new Map([[handedOut.firstNote, handedOut.secondNote]]) }),
            EventPayloadGuard.inspect({ index: new Map<string, unknown>([["k1", { deep: handedOut.firstNote }], ["k2", handedOut.secondNote]]) }),
        ]);

        expect(inspections).toEqual([foundAt("index[<map key>]"), foundAt("index[<map value>].deep")]);
    });

    test("a Set's members in the order they were added", async () =>
    {
        const inspection = await inRequestWithHandedOutObjects((handedOut) =>
            EventPayloadGuard.inspect({ members: new Set<unknown>([{ inner: handedOut.firstNote }, handedOut.secondNote]) }));

        expect(inspection).toEqual(foundAt("members[<set member>].inner"));
    });
});

describe("the limit on how many objects one walk visits", () =>
{
    test("is 10,000 objects, the event itself included", () =>
    {
        expect(EventPayloadGuard.MAXIMUM_VISITED_OBJECTS).toBe(10_000);
    });

    test("an event of exactly that many objects is walked whole, and clean", () =>
    {
        // The event and its list are two of the objects visited.
        const atTheLimit = { list: distinctObjects(EventPayloadGuard.MAXIMUM_VISITED_OBJECTS - 2) };

        expect(EventPayloadGuard.inspect(atTheLimit)).toEqual({ outcome: "clean" });
    });

    test("one object more stops the walk as limit-reached, counting the objects visited, never as clean", () =>
    {
        const pastTheLimit = { list: distinctObjects(EventPayloadGuard.MAXIMUM_VISITED_OBJECTS - 1) };

        expect(EventPayloadGuard.inspect(pastTheLimit)).toEqual({
            outcome: "limit-reached",
            visitedObjectCount: EventPayloadGuard.MAXIMUM_VISITED_OBJECTS,
        });
    });

    test("at the limit, objects already seen that are left over are not more to check, so the walk ends clean", () =>
    {
        const distinct = distinctObjects(EventPayloadGuard.MAXIMUM_VISITED_OBJECTS - 2);
        const atTheLimitThenRepeats = { list: [...distinct, ...distinct.slice(0, 50)] };

        expect(EventPayloadGuard.inspect(atTheLimitThenRepeats)).toEqual({ outcome: "clean" });
    });

    test("one object reached many times counts once, so a long list of it is walked whole", () =>
    {
        const shared = { label: "shared" };

        expect(EventPayloadGuard.inspect({ list: Array.from({ length: 20_000 }, () => shared) })).toEqual({ outcome: "clean" });
    });

    test("a row before the limit is still found; one past it is not looked at, and the walk says it stopped", async () =>
    {
        const inspections = await inRequestWithHandedOutObjects((handedOut) => [
            EventPayloadGuard.inspect({ list: [handedOut.firstNote, ...distinctObjects(20_000)] }),
            EventPayloadGuard.inspect({ list: [...distinctObjects(20_000), handedOut.firstNote] }),
        ]);

        expect(inspections[0]).toEqual(foundAt("list[0]"));
        expect(inspections[1]).toEqual({ outcome: "limit-reached", visitedObjectCount: EventPayloadGuard.MAXIMUM_VISITED_OBJECTS });
    });
});

describe("a dispatch whose check stopped at the limit", () =>
{
    test("is delivered as usual, and says so at debug on the Events channel, naming the event and both counts", async () =>
    {
        const transport = captureLogsAtDebug();
        const heard: unknown[] = [];
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            events.listen(NoteRecordedEvent, (event) =>
            {
                heard.push(event.detail);
            });
        });
        const oversized = distinctObjects(EventPayloadGuard.MAXIMUM_VISITED_OBJECTS);

        await dispatcher.dispatch(new NoteRecordedEvent(oversized));

        const records = await recordsCapturedOnChannel(transport, "Events");

        expect(heard).toEqual([oversized]);
        expect(records.map((record) => [record.levelName, record.context])).toEqual([[
            "DEBUG",
            { event: "NoteRecordedEvent", visitedObjectCount: EventPayloadGuard.MAXIMUM_VISITED_OBJECTS, maximumVisitedObjects: EventPayloadGuard.MAXIMUM_VISITED_OBJECTS },
        ]]);
        expect(records[0]?.message).toContain("only as far as the check's limit");
    });

    test("logs nothing for an event the walk checked whole", async () =>
    {
        const transport = captureLogsAtDebug();
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            events.listen(NoteRecordedEvent, () => undefined);
        });

        await dispatcher.dispatch(new NoteRecordedEvent(distinctObjects(10)));

        expect(await recordsCapturedOnChannel(transport, "Events")).toEqual([]);
    });

    test("with no logger bound, as in a unit test, logs nothing and still delivers", async () =>
    {
        const capture = installCapturingLogger();
        const heard: unknown[] = [];
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            events.listen(NoteRecordedEvent, (event) =>
            {
                heard.push(event.detail);
            });
        });
        const oversized = distinctObjects(EventPayloadGuard.MAXIMUM_VISITED_OBJECTS);

        restoreLoggers.push(capture.restore);
        resetGlobalLogger();

        await dispatcher.dispatch(new NoteRecordedEvent(oversized));

        expect(heard).toEqual([oversized]);
        expect(capture.transport.records()).toEqual([]);
    });
});
