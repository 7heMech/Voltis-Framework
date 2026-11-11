import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import { QueuedListenerPayload } from "@voltis/modules/Job/Payload/QueuedListenerPayload";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { PrototypeSafeJson } from "@voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";

/**
 * `QueuedListenerPayload` is the form an event takes on the queue for
 * one delivery to a queued listener: `{ event, fields }`, the class key
 * a worker finds the event's class again by and the event's own fields,
 * encoded by the rules a job's payload follows. On the worker the event
 * is rebuilt over its class's prototype without its constructor
 * running, each field defined on the event itself, so a setter on the
 * prototype never runs and a `#private` field, which no encoding can
 * reach, is not there.
 */

const OCCURRED_AT = Instant.fromIso("2026-11-09T10:15:30.123Z");

const EVENT_CLASS_KEY = "modules/Accounts/Application/Events/AccountOpenedEvent.ts#AccountOpenedEvent";

const MALFORMED_EVENT_MESSAGE =
    "An event queued for a listener cannot carry event: it is not in the form the queue stores an event in, "
    + "so other code wrote it or it was edited by hand.";

/** One entry for each time `AccountOpenedEvent`'s constructor ran. */
const constructorRuns: string[] = [];

/** Every value `RenamedEvent`'s setter was given. */
const labelWrites: string[] = [];

class AccountOpenedEvent extends ApplicationEvent
{
    public constructor(
        public readonly accountId: number,
        public readonly email: string,
        public readonly openedOn: LocalDate,
        public readonly tags: readonly string[]
    )
    {
        super();
        constructorRuns.push("AccountOpenedEvent");
    }

    public get summary(): string
    {
        return `account ${this.accountId} <${this.email}>`;
    }

    public describe(): string
    {
        return `${this.summary}, opened on ${this.openedOn.toIso()}`;
    }
}

class ProfileChangedEvent extends ApplicationEvent
{
    public constructor(public readonly profile: unknown)
    {
        super();
    }
}

/**
 * Declares `label` as an accessor where the process that queued the
 * event declared a field: a class can change between the process that
 * queues an event and the one that runs its listener.
 */
class RenamedEvent extends ApplicationEvent
{
    public get label(): string
    {
        return "from the prototype's getter";
    }

    public set label(value: string)
    {
        labelWrites.push(value);
    }
}

class SealedTokenEvent extends ApplicationEvent
{
    readonly #token: string;

    public constructor(token: string)
    {
        super();
        this.#token = token;
    }

    public tokenLength(): number
    {
        return this.#token.length;
    }
}

function openedEvent(): AccountOpenedEvent
{
    return new AccountOpenedEvent(7, "ada@example.com", LocalDate.of(2026, 11, 9), ["trial", "eu"]);
}

/** A delivery as a worker reads it: the encoded form carried as JSON text, parsed prototype-safely. */
function carried(encoded: unknown): unknown
{
    return PrototypeSafeJson.parse(JSON.stringify(encoded));
}

beforeEach(() =>
{
    Clock.bind(new FrozenClock(OCCURRED_AT));
    constructorRuns.length = 0;
    labelWrites.length = 0;
});

afterEach(() =>
{
    Clock.restore();
});

describe("QueuedListenerPayload.encode()", () =>
{
    test("an event goes on the queue as its class key and its own fields, eventId and occurredAt among them", () =>
    {
        const event = openedEvent();

        expect(QueuedListenerPayload.encode(event, EVENT_CLASS_KEY, "AccountOpenedEvent")).toEqual({
            event: EVENT_CLASS_KEY,
            fields: {
                eventId: event.eventId,
                occurredAt: { $voltis: "instant", value: "2026-11-09T10:15:30.123Z" },
                accountId: 7,
                email: "ada@example.com",
                openedOn: { $voltis: "local-date", value: "2026-11-09" },
                tags: ["trial", "eu"],
            },
        });
    });

    test("a field the queue cannot carry is refused, naming the event by the name it was given, never by its class key", () =>
    {
        const event = new ProfileChangedEvent({ history: [new Map()] });
        const refusal = FailureCapture.thrown(() => QueuedListenerPayload.encode(event, EVENT_CLASS_KEY, "ProfileChangedEvent"), JobPayloadError);

        expect(refusal.reason).toBe("collection");
        expect(refusal.kind).toBe("listener");
        expect(refusal.path).toBe("ProfileChangedEvent.profile.history[0]");
        expect(refusal.message).toStartWith("An event queued for a listener cannot carry ProfileChangedEvent.profile.history[0]: it is a Map or a Set.");
        expect(refusal.message).not.toContain("modules/Accounts");
    });

    test("a #private field is never encoded: no walk of an object's fields can reach one", () =>
    {
        const encoded = QueuedListenerPayload.encode(new SealedTokenEvent("s3cret-token"), EVENT_CLASS_KEY, "SealedTokenEvent") as {
            readonly fields: Readonly<Record<string, unknown>>;
        };

        expect(Object.keys(encoded.fields).sort()).toEqual(["eventId", "occurredAt"]);
        expect(JSON.stringify(encoded)).not.toContain("s3cret-token");
    });
});

describe("QueuedListenerPayload.decode()", () =>
{
    test("a stored delivery comes back as its class key and its fields, the temporal ones rebuilt", () =>
    {
        const event = openedEvent();
        const delivery = QueuedListenerPayload.decode(carried(QueuedListenerPayload.encode(event, EVENT_CLASS_KEY, "AccountOpenedEvent")));
        const fields = delivery.fields as Readonly<Record<string, unknown>> & { readonly occurredAt: Instant; readonly openedOn: LocalDate };

        expect(delivery.eventClassKey).toBe(EVENT_CLASS_KEY);
        expect(fields.occurredAt).toBeInstanceOf(Instant);
        expect(fields.occurredAt.equals(OCCURRED_AT)).toBe(true);
        expect(fields.openedOn.equals(LocalDate.of(2026, 11, 9))).toBe(true);
        expect(fields.eventId).toBe(event.eventId);
        expect(fields.tags).toEqual(["trial", "eu"]);
    });

    test("a stored field it cannot read is refused under the name the class key ends in, in the listener's words", () =>
    {
        const refusal = FailureCapture.thrown(
            () => QueuedListenerPayload.decode({ event: EVENT_CLASS_KEY, fields: { occurredAt: { $voltis: "zoned", value: "x" } } }),
            JobPayloadError
        );

        expect(refusal.reason).toBe("unknown-tag");
        expect(refusal.kind).toBe("listener");
        expect(refusal.path).toBe("AccountOpenedEvent.occurredAt");
        expect(refusal.message).toStartWith("An event queued for a listener cannot carry AccountOpenedEvent.occurredAt: it has a tag this code does not know");
    });

    test("a class key with no `#` is its own name in a refusal's path", () =>
    {
        const refusal = FailureCapture.thrown(
            () => QueuedListenerPayload.decode({ event: "LegacyEvent", fields: { at: { $voltis: "instant", value: "not a time" } } }),
            JobPayloadError
        );

        expect(refusal.reason).toBe("malformed-temporal");
        expect(refusal.path).toBe("LegacyEvent.at");
    });

    const MALFORMED_DELIVERIES: readonly (readonly [string, unknown])[] = [
        ["null", null],
        ["undefined", undefined],
        ["a string", EVENT_CLASS_KEY],
        ["a number", 7],
        ["an array", [EVENT_CLASS_KEY, {}]],
        ["an array given a class key and fields of its own", Object.assign([], { event: EVENT_CLASS_KEY, fields: {} })],
        ["an empty object", {}],
        ["a class key with no fields", { event: EVENT_CLASS_KEY }],
        ["fields with no class key", { fields: {} }],
        ["a class key that is not a string", { event: 7, fields: {} }],
        ["fields that are null", { event: EVENT_CLASS_KEY, fields: null }],
        ["fields that are an array", { event: EVENT_CLASS_KEY, fields: [] }],
        ["fields that are a string", { event: EVENT_CLASS_KEY, fields: "{}" }],
        ["a class key and fields it only inherits", Object.create({ event: EVENT_CLASS_KEY, fields: {} })],
        ["its own fields and a class key it only inherits", Object.assign(Object.create({ event: EVENT_CLASS_KEY }), { fields: {} })],
        ["its own class key and fields it only inherits", Object.assign(Object.create({ fields: {} }), { event: EVENT_CLASS_KEY })],
    ];

    for (const [label, stored] of MALFORMED_DELIVERIES)
    {
        test(`${label} is not in the form the queue stores an event in, so it is refused as malformed-event`, () =>
        {
            const refusal = FailureCapture.thrown(() => QueuedListenerPayload.decode(stored), JobPayloadError);

            expect(refusal.reason).toBe("malformed-event");
            expect(refusal.kind).toBe("listener");
            expect(refusal.path).toBe("event");
            expect(refusal.code).toBe("job-payload-invalid");
            expect(refusal.message).toBe(MALFORMED_EVENT_MESSAGE);
        });
    }
});

describe("QueuedListenerPayload.rebuild()", () =>
{
    test("the event is rebuilt over its class's prototype without its constructor running, its methods and getters working", () =>
    {
        const event = openedEvent();
        const delivery = QueuedListenerPayload.decode(carried(QueuedListenerPayload.encode(event, EVENT_CLASS_KEY, "AccountOpenedEvent")));

        constructorRuns.length = 0;

        const rebuilt = QueuedListenerPayload.rebuild(AccountOpenedEvent.prototype, delivery.fields) as AccountOpenedEvent;

        expect(constructorRuns).toEqual([]);
        expect(rebuilt).toBeInstanceOf(AccountOpenedEvent);
        expect(rebuilt).toBeInstanceOf(ApplicationEvent);
        expect(rebuilt.summary).toBe("account 7 <ada@example.com>");
        expect(rebuilt.describe()).toBe("account 7 <ada@example.com>, opened on 2026-11-09");
    });

    test("the whole way — encoded, carried as JSON, decoded and rebuilt — the event comes back field for field", () =>
    {
        const event = openedEvent();
        const delivery = QueuedListenerPayload.decode(carried(QueuedListenerPayload.encode(event, EVENT_CLASS_KEY, "AccountOpenedEvent")));
        const rebuilt = QueuedListenerPayload.rebuild(AccountOpenedEvent.prototype, delivery.fields) as AccountOpenedEvent;

        expect(Object.keys(rebuilt).sort()).toEqual(Object.keys(event).sort());
        expect(rebuilt.eventId).toBe(event.eventId);
        expect(rebuilt.occurredAt.equals(event.occurredAt)).toBe(true);
        expect(rebuilt.openedOn.equals(event.openedOn)).toBe(true);
        expect(rebuilt.accountId).toBe(7);
        expect(rebuilt.email).toBe("ada@example.com");
        expect(rebuilt.tags).toEqual(["trial", "eu"]);
    });

    test("a field named like an accessor on the prototype is defined on the event itself, so the setter never runs", () =>
    {
        const rebuilt = QueuedListenerPayload.rebuild(RenamedEvent.prototype, { label: "stored label" }) as RenamedEvent;

        expect(labelWrites).toEqual([]);
        expect(rebuilt.label).toBe("stored label");
    });

    test("each field is a writable, enumerable, configurable data property, as a class field is", () =>
    {
        const rebuilt = QueuedListenerPayload.rebuild(AccountOpenedEvent.prototype, { accountId: 9 });

        expect(Object.getOwnPropertyDescriptor(rebuilt, "accountId")).toEqual({ value: 9, writable: true, enumerable: true, configurable: true });
    });

    test("a stored __proto__ field never changes the rebuilt event's prototype", () =>
    {
        const fields = Object.defineProperty({ accountId: 9 }, "__proto__", {
            value: { isAdmin: true },
            enumerable: true,
            writable: true,
            configurable: true,
        });
        const rebuilt = QueuedListenerPayload.rebuild(AccountOpenedEvent.prototype, fields);

        expect(Object.getPrototypeOf(rebuilt)).toBe(AccountOpenedEvent.prototype);
        expect(Reflect.get(rebuilt, "isAdmin")).toBeUndefined();
    });

    test("an event holding a #private field cannot be queued: rebuilt without it, a method that reads it throws a TypeError", () =>
    {
        const delivery = QueuedListenerPayload.decode(carried(QueuedListenerPayload.encode(new SealedTokenEvent("s3cret-token"), EVENT_CLASS_KEY, "SealedTokenEvent")));
        const rebuilt = QueuedListenerPayload.rebuild(SealedTokenEvent.prototype, delivery.fields) as SealedTokenEvent;

        expect(rebuilt).toBeInstanceOf(SealedTokenEvent);
        expect(() => rebuilt.tokenLength()).toThrow(TypeError);
    });
});
