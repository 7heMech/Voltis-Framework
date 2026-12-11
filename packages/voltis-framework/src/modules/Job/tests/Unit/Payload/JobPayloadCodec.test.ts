import { afterEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { copyOf } from "#voltis/modules/Database/Orm/Helpers/copyOf";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { InvalidIsoStringError } from "#voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import { IsoPrecision } from "#voltis/modules/DateTime/Types/IsoPrecision";
import { JobPayloadError } from "#voltis/modules/Job/Errors/JobPayloadError";
import { JobPayloadCodec } from "#voltis/modules/Job/Payload/JobPayloadCodec";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { clearGlobalConfigState, installTestConfigRepository } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { AuditNoteRepository, Basket } from "#voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
import type { JobPayloadRefusalReason } from "#voltis/modules/Job/Types/JobPayloadRefusalReason";

/**
 * `JobPayloadCodec` is the boundary a job's data crosses: what it is
 * queued with, and what a worker reads back, perhaps days later in
 * another process. It allows plain data and the four temporal values,
 * and refuses, naming where in the payload and why — never the value,
 * which may be anything the application holds — whatever a queue could
 * not store or would hand back changed. The same rules apply to the
 * fields of an event queued for a listener, in the listener's words.
 */

/** Text a refused value or key holds, which no refusal may repeat. */
const SECRET = "SECRET-7f3a";

const JOB_CARRIER = "A job's payload cannot carry";

const LISTENER_CARRIER = "An event queued for a listener cannot carry";

const AT = "2026-11-09T10:15:30.123Z";

/** Plain data, the shape a value object's own value takes. */
class Ledger
{
    public constructor(public readonly balance: number) {}
}

class LedgerIndex extends Map<string, number> {}

/** An application event whose own fields `encodeOwnFields()` carries. */
class AccountOpenedEvent extends ApplicationEvent
{
    public related: unknown = null;

    public constructor(
        public readonly accountId: number,
        public readonly profile: unknown
    )
    {
        super();
    }

    /** On the prototype, so not one of the event's own fields. */
    public get label(): string
    {
        return `account ${this.accountId}`;
    }
}

/**
 * What a worker reads back: the payload encoded, carried as JSON text
 * as the sync driver carries it (a `jsonb` column stores the same
 * text), parsed and decoded.
 */
function throughTheQueue(payload: unknown): unknown
{
    const carriedText = JSON.stringify(JobPayloadCodec.encode(payload));

    return JobPayloadCodec.decode(PrototypeSafeJson.parse(carriedText));
}

/** An object nested `levels` deep: `{ a: { a: … {} } }`. */
function nestedObjects(levels: number): unknown
{
    let nested: unknown = {};

    for (let level = 0; level < levels; level += 1)
    {
        nested = { a: nested };
    }

    return nested;
}

/** An array nested `levels` deep: `[[…[]]]`. */
function nestedArrays(levels: number): unknown
{
    let nested: unknown = [];

    for (let level = 0; level < levels; level += 1)
    {
        nested = [nested];
    }

    return nested;
}

/** An object with one own property under `key` that is an accessor, never a value. */
function withAccessor(key: string, descriptor: PropertyDescriptor): object
{
    return Object.defineProperty({}, key, { ...descriptor, enumerable: true, configurable: true });
}

function installIsoPrecision(precision: IsoPrecision): void
{
    installTestConfigRepository().register("datetime", { iso: { precision: precision }, weekStart: "monday" }, "test");
}

type ExpectedRefusal = {
    readonly path: string;
    readonly reason: JobPayloadRefusalReason;

    /** A phrase only this reason's description writes. */
    readonly phrase: string;
};

/**
 * The refusal `work` throws, pinned to its path: the class, the reason,
 * the path both as a field and in the message, and the reason's own
 * wording, in the words a job's payload is refused in.
 */
function expectJobRefusal(work: () => unknown, expected: ExpectedRefusal): JobPayloadError
{
    const refusal = FailureCapture.thrown(work, JobPayloadError);

    expect(refusal.reason).toBe(expected.reason);
    expect(refusal.path).toBe(expected.path);
    expect(refusal.kind).toBe("job");
    expect(refusal.code).toBe("job-payload-invalid");
    expect(refusal.message).toStartWith(`${JOB_CARRIER} ${expected.path}: `);
    expect(refusal.message).toContain(expected.phrase);

    return refusal;
}

/** The same, in the words an event queued for a listener is refused in. */
function expectListenerRefusal(work: () => unknown, expected: ExpectedRefusal): JobPayloadError
{
    const refusal = FailureCapture.thrown(work, JobPayloadError);

    expect(refusal.reason).toBe(expected.reason);
    expect(refusal.path).toBe(expected.path);
    expect(refusal.kind).toBe("listener");
    expect(refusal.message).toStartWith(`${LISTENER_CARRIER} ${expected.path}: `);
    expect(refusal.message).toContain(expected.phrase);

    return refusal;
}

afterEach(() =>
{
    clearGlobalConfigState();
});

describe("JobPayloadCodec.encode() — the values a payload may hold", () =>
{
    test("null, booleans, finite numbers and strings travel as they are", () =>
    {
        for (const value of [null, true, false, 0, 1, -1, 3.25, "", "plain text"])
        {
            expect(JobPayloadCodec.encode(value)).toBe(value);
            expect(throughTheQueue(value)).toBe(value);
        }
    });

    test("arrays and plain objects, nested, come back equal", () =>
    {
        const payload = {
            orderId: 41,
            lines: [{ sku: "A-1", quantity: 2 }, { sku: "B-7", quantity: 1, notes: null }],
            flags: { gift: true, express: false },
            empty: { list: [], record: {} },
        };

        expect(JobPayloadCodec.encode(payload)).toEqual(payload);
        expect(throughTheQueue(payload)).toEqual(payload);
    });

    test("the result is a copy, so changing the payload after it was queued changes nothing queued", () =>
    {
        const payload = { tags: ["first"], owner: { id: 1 } };
        const encoded = JobPayloadCodec.encode(payload);

        payload.tags.push("added later");
        payload.owner.id = 2;

        expect(encoded).toEqual({ tags: ["first"], owner: { id: 1 } });
    });

    test("an object with no prototype is plain data, and comes back as an ordinary object", () =>
    {
        const bare: Record<string, unknown> = Object.create(null);

        bare.region = "eu-west";

        expect(JobPayloadCodec.encode(bare)).toEqual({ region: "eu-west" });
        expect(Object.getPrototypeOf(throughTheQueue(bare))).toBe(Object.prototype);
    });

    test("one object reached twice is not a cycle: each place carries its own copy", () =>
    {
        const shared = { currency: "GBP" };
        const encoded = JobPayloadCodec.encode({ billing: shared, shipping: shared, history: [shared, shared] });

        expect(encoded).toEqual({ billing: shared, shipping: shared, history: [shared, shared] });
    });

    test("strings are carried exactly: emoji, combining marks and separators are neither refused nor normalised", () =>
    {
        const decomposed = "é";
        const precomposed = "é";

        for (const text of ["\u{1F642}", "family \u{1F468}\u200D\u{1F469}\u200D\u{1F467}", decomposed, precomposed, "\u2028\u2029", "\uFEFFbom", "del\x7F", "bell\x07", "tab\tnewline\n"])
        {
            expect(throughTheQueue(text)).toBe(text);
        }

        // NFC would fold the two into one; the queue keeps what was sent.
        expect(throughTheQueue(decomposed)).not.toBe(precomposed);
        expect((throughTheQueue(decomposed) as string).length).toBe(2);
    });

    test("keys that are data — spaces, digits, emoji, the empty key, names Object.prototype also uses — travel as they are", () =>
    {
        const payload = {
            "user name": 1,
            "0": 2,
            "\u{1F642}": 3,
            "": 4,
            hasOwnProperty: 5,
            toString: 6,
            prototype: { kept: true },
        };

        expect(JobPayloadCodec.encode(payload)).toEqual(payload);
        expect(throughTheQueue(payload)).toEqual(payload);
    });

    test("a `constructor` key is ordinary data unless its value owns a `prototype`", () =>
    {
        for (const payload of [{ constructor: "OrderPlaced" }, { constructor: {} }, { constructor: { name: "x" } }, { constructor: [] }])
        {
            expect(JobPayloadCodec.encode(payload)).toEqual(payload);
        }
    });
});

describe("JobPayloadCodec — numbers", () =>
{
    test("-0 is accepted, and comes back as 0, the one change the codec allows", () =>
    {
        const comingBack = throughTheQueue({ balance: -0 }) as { readonly balance: number };

        expect(() => JobPayloadCodec.encode(-0)).not.toThrow();
        expect(Object.is(comingBack.balance, 0)).toBe(true);
        expect(Object.is(throughTheQueue(-0), 0)).toBe(true);
    });

    test("doubles at both ends of their range, the largest and the smallest of each sign, come back exactly", () =>
    {
        for (const extreme of [Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE, -Number.MIN_VALUE])
        {
            expect(Object.is(throughTheQueue(extreme), extreme)).toBe(true);
        }
    });

    test("integers past 2^53 and inexact decimals come back as the very double that was queued", () =>
    {
        for (const value of [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 2 ** 53 + 2, -(2 ** 60), 0.1 + 0.2, Number.EPSILON])
        {
            expect(Object.is(throughTheQueue(value), value)).toBe(true);
        }
    });

    test("NaN and the infinities are refused, at any depth, naming where", () =>
    {
        expectJobRefusal(() => JobPayloadCodec.encode(Number.NaN), { path: "payload", reason: "not-finite", phrase: "it is NaN or an infinity" });
        expectJobRefusal(() => JobPayloadCodec.encode({ ratio: Number.POSITIVE_INFINITY }), { path: "payload.ratio", reason: "not-finite", phrase: "which JSON cannot hold" });
        expectJobRefusal(() => JobPayloadCodec.encode({ readings: [1, Number.NEGATIVE_INFINITY] }), { path: "payload.readings[1]", reason: "not-finite", phrase: "it is NaN or an infinity" });
    });
});

describe("JobPayloadCodec — temporal values", () =>
{
    test("each of the four travels as a tagged object, at millisecond precision", () =>
    {
        expect(JobPayloadCodec.encode(Instant.fromIso(AT))).toEqual({ $voltis: "instant", value: AT });
        expect(JobPayloadCodec.encode(LocalDateTime.of(2026, 11, 9, 10, 15, 30, 123))).toEqual({ $voltis: "local-date-time", value: "2026-11-09T10:15:30.123" });
        expect(JobPayloadCodec.encode(LocalDate.of(2026, 11, 9))).toEqual({ $voltis: "local-date", value: "2026-11-09" });
        expect(JobPayloadCodec.encode(LocalTime.of(10, 15, 30, 123))).toEqual({ $voltis: "local-time", value: "10:15:30.123" });
    });

    test("a whole second is still written with its three millisecond digits", () =>
    {
        expect(JobPayloadCodec.encode(Instant.fromIso("2026-11-09T10:15:30Z"))).toEqual({ $voltis: "instant", value: "2026-11-09T10:15:30.000Z" });
        expect(JobPayloadCodec.encode(LocalTime.MIDNIGHT)).toEqual({ $voltis: "local-time", value: "00:00:00.000" });
    });

    test("milliseconds survive when datetime.iso.precision is seconds, which toJSON() follows and the codec does not", () =>
    {
        installIsoPrecision(IsoPrecision.Seconds);

        const instant = Instant.fromIso(AT);
        const localDateTime = LocalDateTime.of(2026, 11, 9, 10, 15, 30, 123);
        const localTime = LocalTime.of(10, 15, 30, 123);

        // The setting really is in force: the values' own JSON drops the milliseconds.
        expect(instant.toJSON()).toBe("2026-11-09T10:15:30Z");
        expect(localDateTime.toJSON()).toBe("2026-11-09T10:15:30");
        expect(localTime.toJSON()).toBe("10:15:30");

        expect(JobPayloadCodec.encode(instant)).toEqual({ $voltis: "instant", value: AT });
        expect(JobPayloadCodec.encode(localDateTime)).toEqual({ $voltis: "local-date-time", value: "2026-11-09T10:15:30.123" });
        expect(JobPayloadCodec.encode(localTime)).toEqual({ $voltis: "local-time", value: "10:15:30.123" });
        expect((throughTheQueue(instant) as Instant).equals(instant)).toBe(true);
    });

    test("the codec never reads the setting, so it encodes with no config installed at all", () =>
    {
        clearGlobalConfigState();

        // With nothing installed, anything that reads the setting throws.
        expect(() => Instant.fromIso(AT).toJSON()).toThrow();

        expect(JobPayloadCodec.encode({ at: Instant.fromIso(AT), time: LocalTime.of(1, 2, 3, 4) })).toEqual({
            at: { $voltis: "instant", value: AT },
            time: { $voltis: "local-time", value: "01:02:03.004" },
        });
    });

    test("decode() rebuilds each as an instance of its own class, equal to the value queued", () =>
    {
        const payload = {
            at: Instant.fromIso(AT),
            localDateTime: LocalDateTime.of(2026, 11, 9, 10, 15, 30, 123),
            date: LocalDate.of(2026, 11, 9),
            time: LocalTime.of(10, 15, 30, 123),
        };
        const comingBack = throughTheQueue(payload) as typeof payload;

        expect(comingBack.at).toBeInstanceOf(Instant);
        expect(comingBack.localDateTime).toBeInstanceOf(LocalDateTime);
        expect(comingBack.date).toBeInstanceOf(LocalDate);
        expect(comingBack.time).toBeInstanceOf(LocalTime);
        expect(comingBack.at.equals(payload.at)).toBe(true);
        expect(comingBack.localDateTime.equals(payload.localDateTime)).toBe(true);
        expect(comingBack.date.equals(payload.date)).toBe(true);
        expect(comingBack.time.equals(payload.time)).toBe(true);
    });

    test("values at the ends of their ranges, before the epoch, before year 1 and on a leap day come back equal", () =>
    {
        const values: readonly (Instant | LocalDate | LocalDateTime | LocalTime)[] = [
            Instant.EARLIEST,
            Instant.LATEST,
            Instant.fromEpochMilliseconds(-1),
            Instant.fromIso("2024-02-29T23:59:59.999Z"),
            LocalDate.MIN,
            LocalDate.MAX,
            LocalDate.of(0, 1, 1),
            LocalDate.of(-1, 12, 31),
            LocalDate.of(10_000, 1, 1),
            LocalDateTime.of(275_760, 9, 13, 23, 59, 59, 999),
            LocalDateTime.of(-271_821, 4, 20, 0, 0, 0, 0),
            LocalTime.MIN,
            LocalTime.MAX,
        ];

        for (const value of values)
        {
            const comingBack = throughTheQueue(value) as typeof value;

            expect(comingBack.constructor).toBe(value.constructor);
            expect((comingBack as Instant).equals(value as Instant)).toBe(true);
        }
    });

    test("temporal values nested in arrays and objects are found and tagged", () =>
    {
        const comingBack = throughTheQueue({ schedule: [{ on: LocalDate.of(2026, 1, 31), at: LocalTime.NOON }] }) as {
            readonly schedule: readonly { readonly on: LocalDate; readonly at: LocalTime }[];
        };

        expect(comingBack.schedule[0]?.on.equals(LocalDate.of(2026, 1, 31))).toBe(true);
        expect(comingBack.schedule[0]?.at.equals(LocalTime.NOON)).toBe(true);
    });

    test("a Date is refused, pointing at Instant, an invalid one included", () =>
    {
        expectJobRefusal(() => JobPayloadCodec.encode({ placedAt: new Date(0) }), { path: "payload.placedAt", reason: "date", phrase: "it is a Date. Send an Instant instead." });
        expectJobRefusal(() => JobPayloadCodec.encode([new Date(Number.NaN)]), { path: "payload[0]", reason: "date", phrase: "Send an Instant instead." });
    });

    test("a Duration is not one of the four, so it is refused as a class instance rather than tagged", () =>
    {
        expectJobRefusal(() => JobPayloadCodec.encode({ wait: Duration.ofMinutes(5) }), { path: "payload.wait", reason: "class-instance", phrase: "it is a class instance" });
    });
});

describe("JobPayloadCodec.encode() — every refusal names where and why", () =>
{
    const REFUSALS: readonly (readonly [string, () => unknown, ExpectedRefusal])[] = [
        ["undefined as the whole payload", () => undefined, { path: "payload", reason: "undefined", phrase: "it is undefined. Leave the key out, or use null." }],
        ["undefined under a key", () => ({ note: undefined }), { path: "payload.note", reason: "undefined", phrase: "Leave the key out, or use null." }],
        ["undefined in an array", () => ({ notes: ["a", undefined] }), { path: "payload.notes[1]", reason: "undefined", phrase: "it is undefined." }],
        ["a bigint", () => ({ accountId: 10n }), { path: "payload.accountId", reason: "bigint", phrase: "Send it as a string." }],
        ["a Map", () => ({ index: new Map([["a", 1]]) }), { path: "payload.index", reason: "collection", phrase: "it is a Map or a Set. Send an array or a plain object instead." }],
        ["a Set", () => ({ ids: new Set([1, 2]) }), { path: "payload.ids", reason: "collection", phrase: "it is a Map or a Set." }],
        ["a subclass of Map", () => ({ index: new LedgerIndex() }), { path: "payload.index", reason: "collection", phrase: "it is a Map or a Set." }],
        ["an arrow function", () => ({ callback: () => 1 }), { path: "payload.callback", reason: "function", phrase: "it is a function." }],
        ["a class", () => ({ type: Ledger }), { path: "payload.type", reason: "function", phrase: "it is a function." }],
        ["an async function", () => [async () => 1], { path: "payload[0]", reason: "function", phrase: "it is a function." }],
        ["a symbol value", () => ({ marker: Symbol("marker") }), { path: "payload.marker", reason: "symbol", phrase: "it is a symbol." }],
        ["a symbol key", () => ({ [Symbol("hidden")]: 1, visible: 2 }), { path: "payload", reason: "symbol-key", phrase: "it has a symbol key, which JSON would drop." }],
        ["a well-known symbol key", () => ({ nested: { [Symbol.iterator]: 1 } }), { path: "payload.nested", reason: "symbol-key", phrase: "it has a symbol key" }],
        ["a class instance", () => ({ ledger: new Ledger(5) }), { path: "payload.ledger", reason: "class-instance", phrase: "rebuild the object inside the job." }],
        ["a boxed string", () => ({ name: new String("boxed") }), { path: "payload.name", reason: "class-instance", phrase: "it is a class instance." }],
        ["bytes", () => ({ digest: new Uint8Array([1, 2]) }), { path: "payload.digest", reason: "class-instance", phrase: "it is a class instance." }],
        ["a regular expression", () => ({ pattern: /a+/u }), { path: "payload.pattern", reason: "class-instance", phrase: "it is a class instance." }],
        ["a promise", () => ({ pending: Promise.resolve(1) }), { path: "payload.pending", reason: "class-instance", phrase: "it is a class instance." }],
        ["a WeakMap", () => ({ cache: new WeakMap() }), { path: "payload.cache", reason: "class-instance", phrase: "it is a class instance." }],
        ["an error", () => ({ failure: new Error("boom") }), { path: "payload.failure", reason: "class-instance", phrase: "it is a class instance." }],
        ["an object whose prototype is another plain object", () => ({ settings: Object.create({ inherited: true }) }), { path: "payload.settings", reason: "class-instance", phrase: "it is a class instance." }],
        ["a getter", () => ({ totals: withAccessor("sum", { get: () => 1 }) }), { path: "payload.totals.sum", reason: "accessor", phrase: "it is a getter or a setter. Send the value itself." }],
        ["a setter with no getter", () => withAccessor("sum", { set: () => undefined }), { path: "payload.sum", reason: "accessor", phrase: "it is a getter or a setter." }],
        ["an array of holes alone", () => ({ slots: new Array(3) }), { path: "payload.slots[0]", reason: "sparse-array", phrase: "it is an array with holes, which JSON would turn into nulls." }],
        ["the key the codec tags temporal values with", () => ({ $voltis: "instant", value: AT }), { path: "payload.$voltis", reason: "reserved-key", phrase: "it uses a key reserved for tagging temporal values." }],
        ["the tag key deep inside an array", () => ({ items: [{ ok: 1 }, { $voltis: 1 }] }), { path: "payload.items[1].$voltis", reason: "reserved-key", phrase: "reserved for tagging temporal values" }],
    ];

    for (const [label, buildPayload, expected] of REFUSALS)
    {
        test(`${label} is refused as ${expected.reason}, at ${expected.path}`, () =>
        {
            const payload = buildPayload();

            expectJobRefusal(() => JobPayloadCodec.encode(payload), expected);
        });
    }

    test("an array with a hole in the middle is refused at the hole, not at the array", () =>
    {
        const readings: number[] = [1, 2, 3];

        delete readings[1];

        expectJobRefusal(() => JobPayloadCodec.encode({ readings }), { path: "payload.readings[1]", reason: "sparse-array", phrase: "it is an array with holes" });
    });

    test("a getter is refused without being run, so its side effects and its failures never happen", () =>
    {
        const getterRuns: string[] = [];
        const payload = withAccessor("total", {
            get: function(): number
            {
                getterRuns.push("ran");

                throw new Error("a getter the codec must not run");
            },
        });

        expectJobRefusal(() => JobPayloadCodec.encode(payload), { path: "payload.total", reason: "accessor", phrase: "it is a getter or a setter." });
        expect(getterRuns).toEqual([]);
    });

    test("an object that refers back to itself is refused at the reference that closes the loop", () =>
    {
        const order: Record<string, unknown> = { id: 1 };

        order.self = order;

        expectJobRefusal(() => JobPayloadCodec.encode(order), { path: "payload.self", reason: "cycle", phrase: "it refers back to itself." });
    });

    test("an array holding itself, and a loop through an object and an array, are cycles too", () =>
    {
        const list: unknown[] = [1];

        list.push(list);

        const holder: { readonly items: unknown[] } = { items: [] };

        holder.items.push({ back: holder });

        expectJobRefusal(() => JobPayloadCodec.encode(list), { path: "payload[1]", reason: "cycle", phrase: "it refers back to itself." });
        expectJobRefusal(() => JobPayloadCodec.encode(holder), { path: "payload.items[0].back", reason: "cycle", phrase: "it refers back to itself." });
    });

    test("nesting past the database's depth is refused at the first level too deep; one level less is carried", () =>
    {
        expect(() => JobPayloadCodec.encode(nestedObjects(511))).not.toThrow();
        expect(() => JobPayloadCodec.encode(nestedArrays(511))).not.toThrow();

        const tooDeepObjects = expectJobRefusal(() => JobPayloadCodec.encode(nestedObjects(512)), {
            path: `payload${".a".repeat(512)}`,
            reason: "too-deep",
            phrase: "it is nested too deeply to store.",
        });
        const tooDeepArrays = expectJobRefusal(() => JobPayloadCodec.encode(nestedArrays(512)), {
            path: `payload${"[0]".repeat(512)}`,
            reason: "too-deep",
            phrase: "it is nested too deeply to store.",
        });

        expect(tooDeepObjects.path.length).toBe("payload".length + 2 * 512);
        expect(tooDeepArrays.path.length).toBe("payload".length + 3 * 512);
    });
});

describe("JobPayloadCodec.encode() — what the database would refuse or alter", () =>
{
    test("a lone surrogate in a string is refused: a leading half, a trailing half, and an emoji cut in two", () =>
    {
        for (const text of ["\ud800", `${SECRET}\udfff`, `cut \u{1F642}`.slice(0, -1)])
        {
            const refusal = expectJobRefusal(() => JobPayloadCodec.encode({ comment: text }), {
                path: "payload.comment",
                reason: "lone-surrogate",
                phrase: "it holds a lone surrogate, half of a UTF-16 pair, which has no UTF-8 form.",
            });

            expect(refusal.message).not.toContain(SECRET);
        }
    });

    test("a NUL character in a string is refused, wherever in the string it sits", () =>
    {
        for (const text of ["\x00", `${SECRET}\x00`, `\x00${SECRET}`])
        {
            const refusal = expectJobRefusal(() => JobPayloadCodec.encode([text]), {
                path: "payload[0]",
                reason: "nul",
                phrase: "it holds a NUL character, which the database cannot store in a document.",
            });

            expect(refusal.message).not.toContain(SECRET);
        }
    });

    test("a key holding a NUL or a lone surrogate is refused, and the key, which may be data, is never named", () =>
    {
        const nulRefusal = expectJobRefusal(() => JobPayloadCodec.encode({ profile: { [`${SECRET}\x00`]: 1 } }), {
            path: "payload.profile[<key>]",
            reason: "nul",
            phrase: "it holds a NUL character",
        });
        const surrogateRefusal = expectJobRefusal(() => JobPayloadCodec.encode({ [`${SECRET}\ud800`]: 1 }), {
            path: "payload[<key>]",
            reason: "lone-surrogate",
            phrase: "it holds a lone surrogate",
        });

        expect(nulRefusal.message).not.toContain(SECRET);
        expect(surrogateRefusal.message).not.toContain(SECRET);
    });

    test("a key that is not a plain name stays out of every path, whatever is refused below it", () =>
    {
        for (const key of [`${SECRET} with spaces`, "0", "\u{1F642}", "", "a-b"])
        {
            const refusal = expectJobRefusal(() => JobPayloadCodec.encode({ customer: { [key]: undefined } }), {
                path: "payload.customer[<key>]",
                reason: "undefined",
                phrase: "it is undefined.",
            });

            expect(refusal.message).not.toContain(SECRET);
        }
    });

    test("a plain name is the key itself in the path, `$` and `_` included", () =>
    {
        expectJobRefusal(() => JobPayloadCodec.encode({ _meta: { $price: undefined } }), { path: "payload._meta.$price", reason: "undefined", phrase: "it is undefined." });
    });

    test("an own __proto__ key is refused, however it was made", () =>
    {
        const parsed: unknown = JSON.parse(`{"__proto__": {"isAdmin": true}, "name": "${SECRET}"}`);
        const literal = { ["__proto__"]: { isAdmin: true } };
        const bare: Record<string, unknown> = Object.create(null);

        bare["__proto__"] = { isAdmin: true };

        expectJobRefusal(() => JobPayloadCodec.encode(parsed), { path: "payload", reason: "dangerous-key", phrase: "it has a prototype-polluting key, an own __proto__ or a constructor.prototype." });
        expectJobRefusal(() => JobPayloadCodec.encode({ settings: literal }), { path: "payload.settings", reason: "dangerous-key", phrase: "an own __proto__" });
        expectJobRefusal(() => JobPayloadCodec.encode([bare]), { path: "payload[0]", reason: "dangerous-key", phrase: "an own __proto__" });
    });

    test("a constructor.prototype shape is refused, whatever the prototype holds", () =>
    {
        for (const prototypeValue of [{ polluted: true }, 1, null])
        {
            expectJobRefusal(() => JobPayloadCodec.encode({ options: { constructor: { prototype: prototypeValue } } }), {
                path: "payload.options",
                reason: "dangerous-key",
                phrase: "a constructor.prototype",
            });
        }
    });

    test("no refusal repeats the value it refused: neither a string nor a bigint reaches the message or the path", () =>
    {
        const refusals = [
            FailureCapture.thrown(() => JobPayloadCodec.encode({ token: `${SECRET}\x00` }), JobPayloadError),
            FailureCapture.thrown(() => JobPayloadCodec.encode({ token: `${SECRET}\ud800` }), JobPayloadError),
            FailureCapture.thrown(() => JobPayloadCodec.encode({ token: 98_765_432_123n }), JobPayloadError),
        ];

        for (const refusal of refusals)
        {
            expect(refusal.path).toBe("payload.token");
            expect(refusal.message).not.toContain(SECRET);
            expect(refusal.message).not.toContain("98765432123");
        }
    });
});

describe("JobPayloadCodec.encode() — an object the ORM handed out", () =>
{
    const boundDatabases: FakeOrmDatabase[] = [];

    function bindDatabase(): void
    {
        boundDatabases.push(FakeOrmDatabase.bind());
    }

    afterEach(async () =>
    {
        for (const database of boundDatabases.splice(0))
        {
            await database.release();
        }
    });

    test("an entity built inside the request is refused, pointing at its id and copyOf()", async () =>
    {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const basket = Basket.create("weekly shop");

            expectJobRefusal(() => JobPayloadCodec.encode({ basket }), {
                path: "payload.basket",
                reason: "request-owned",
                phrase: "it is an object the ORM handed out, which belongs to the request that read it. Carry its id and load it inside the job, or carry a plain copy from copyOf().",
            });
        });
    });

    test("a row from make() is refused, and its plain copy from copyOf() is carried", async () =>
    {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const note = new AuditNoteRepository().make({ body: "checked" });

            expectJobRefusal(() => JobPayloadCodec.encode([note]), { path: "payload[0]", reason: "request-owned", phrase: "Carry its id" });
            expect(throughTheQueue([copyOf(note)])).toEqual([{ body: "checked" }]);
        });
    });

    test("one from a request that has ended is refused the same way, outside any request: the marker is read before anything that could refuse", async () =>
    {
        bindDatabase();

        const keptFromEndedRequest = await runInTestRequestScope(async () =>
        {
            return { basket: Basket.create("left behind"), note: new AuditNoteRepository().make({ body: "left behind" }) };
        });

        expectJobRefusal(() => JobPayloadCodec.encode({ basket: keptFromEndedRequest.basket }), { path: "payload.basket", reason: "request-owned", phrase: "Carry its id" });
        expectJobRefusal(() => JobPayloadCodec.encode({ note: keptFromEndedRequest.note }), { path: "payload.note", reason: "request-owned", phrase: "Carry its id" });

        await runInTestRequestScope(async () =>
        {
            expectJobRefusal(() => JobPayloadCodec.encode({ note: keptFromEndedRequest.note }), { path: "payload.note", reason: "request-owned", phrase: "Carry its id" });
        });
    });

    test("an event's field holding one is refused in the listener's words", async () =>
    {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const event = new AccountOpenedEvent(7, { basket: Basket.create("weekly shop") });

            expectListenerRefusal(() => JobPayloadCodec.encodeOwnFields(event, "AccountOpenedEvent"), {
                path: "AccountOpenedEvent.profile.basket",
                reason: "request-owned",
                phrase: "Carry its id and load it inside the listener, or carry a plain copy from copyOf().",
            });
        });
    });
});

describe("JobPayloadCodec.decode() — what a worker reads back", () =>
{
    test("plain data comes back as it went", () =>
    {
        const stored = { id: 4, lines: [{ sku: "A", tags: ["x", "y"] }], note: null, gift: false };

        expect(JobPayloadCodec.decode(stored)).toEqual(stored);
    });

    test("an own __proto__ key in stored data is refused, at any depth, rather than setting the decoded object's prototype", () =>
    {
        // Regression: data parsed without the prototype-safe parser keeps
        // an own __proto__ key, and decoding assigned it, so the decoded
        // object took the stored object as its prototype.
        const parsed: unknown = JSON.parse('{"__proto__": {"isAdmin": true}, "name": "receipt"}');
        const nested: unknown = JSON.parse('{"order": {"lines": [{"__proto__": {"isAdmin": true}}]}}');

        expectJobRefusal(() => JobPayloadCodec.decode(parsed), {
            path: "payload",
            reason: "dangerous-key",
            phrase: "it has a prototype-polluting key, an own __proto__ or a constructor.prototype.",
        });
        expectJobRefusal(() => JobPayloadCodec.decode(nested), {
            path: "payload.order.lines[0]",
            reason: "dangerous-key",
            phrase: "an own __proto__",
        });
    });

    test("a constructor.prototype shape in stored data is refused, as encode() refuses it", () =>
    {
        expectJobRefusal(() => JobPayloadCodec.decode({ options: { constructor: { prototype: { polluted: true } } } }), {
            path: "payload.options",
            reason: "dangerous-key",
            phrase: "a constructor.prototype",
        });
    });

    test("an event's stored fields are held to the same rule, in a listener's words", () =>
    {
        expectListenerRefusal(() => JobPayloadCodec.decodeFields(JSON.parse('{"__proto__": {"isAdmin": true}}'), "UserRegisteredEvent"), {
            path: "UserRegisteredEvent",
            reason: "dangerous-key",
            phrase: "an own __proto__",
        });
    });

    test("decoded objects are plain, keyed as stored though in sorted order, and a constructor key that is data comes back as data", () =>
    {
        const decoded = JobPayloadCodec.decode({ constructor: "Receipt", toString: "printed", hasOwnProperty: 3 }) as Record<string, unknown>;

        expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
        expect(decoded["constructor"]).toBe("Receipt");
        expect(Object.getOwnPropertyDescriptor(decoded, "toString")).toEqual({
            value: "printed",
            writable: true,
            enumerable: true,
            configurable: true,
        });
        expect(Object.keys(decoded)).toEqual(["constructor", "hasOwnProperty", "toString"]);
    });

    test("a tag this code does not know is refused, since a newer process may have queued it", () =>
    {
        for (const tag of ["zoned-date-time", "INSTANT", 7, null])
        {
            expectJobRefusal(() => JobPayloadCodec.decode({ when: [{ $voltis: tag, value: AT }] }), {
                path: "payload.when[0]",
                reason: "unknown-tag",
                phrase: "it has a tag this code does not know, so a newer process may have queued it.",
            });
        }
    });

    test("a tagged value with no text is refused as malformed, before its tag is looked at", () =>
    {
        for (const stored of [{ $voltis: "instant" }, { $voltis: "instant", value: 1_731_147_330_123 }, { $voltis: "no-such-tag", value: null }])
        {
            const refusal = expectJobRefusal(() => JobPayloadCodec.decode({ at: stored }), {
                path: "payload.at",
                reason: "malformed-temporal",
                phrase: "it is a temporal value this code cannot read.",
            });

            expect(refusal.cause).toBeUndefined();
        }
    });

    test("text its tag cannot parse is refused as malformed, keeping the parse failure as its cause and the text out of its message", () =>
    {
        const unreadable = [
            { $voltis: "instant", value: `${SECRET}` },
            { $voltis: "instant", value: "+275760-09-13T00:00:00.001Z" },
            { $voltis: "instant", value: "2026-02-30T00:00:00.000Z" },
            { $voltis: "local-date", value: AT },
            { $voltis: "local-time", value: "24:00:00.000" },
            { $voltis: "local-date-time", value: "2026-11-09" },
        ];

        for (const stored of unreadable)
        {
            const refusal = expectJobRefusal(() => JobPayloadCodec.decode([stored]), {
                path: "payload[0]",
                reason: "malformed-temporal",
                phrase: "it is a temporal value this code cannot read.",
            });

            expect(refusal.cause).toBeInstanceOf(InvalidIsoStringError);
            expect(refusal.message).not.toContain(stored.value);
        }
    });
});

describe("JobPayloadCodec.decode() — keys in one order, whichever driver carried the data", () =>
{
    /**
     * Written in an order a jsonb column would change, since it puts the
     * shortest keys first, and that sorting by code unit changes too:
     * zebra, apple, kiwi, b at the top; banana before Mango, whose capital
     * sorts first; yew before ash inside an array.
     */
    const WRITTEN = { zebra: 1, apple: { banana: "b", Mango: "m" }, kiwi: [{ yew: true, ash: false }], b: 2 };
    const SORTED_TEXT = '{"apple":{"Mango":"m","banana":"b"},"b":2,"kiwi":[{"ash":false,"yew":true}],"zebra":1}';

    /** The same document with its keys in the order jsonb stores them: shortest first, then by byte. */
    const AS_JSONB_ORDERS_IT = { b: 2, kiwi: [{ ash: false, yew: true }], apple: { Mango: "m", banana: "b" }, zebra: 1 };

    test("every object decode() builds has its keys sorted by code unit, at every depth and inside arrays", () =>
    {
        expect(JSON.stringify(JobPayloadCodec.decode(WRITTEN))).toBe(SORTED_TEXT);
    });

    test("a payload as the sync driver carries it and as a jsonb column hands it back decode to one order", () =>
    {
        expect(JSON.stringify(throughTheQueue(WRITTEN))).toBe(SORTED_TEXT);
        expect(JSON.stringify(JobPayloadCodec.decode(AS_JSONB_ORDERS_IT))).toBe(SORTED_TEXT);
    });

    test("encode() keeps the order the keys were written in: only the read back sorts them", () =>
    {
        expect(JSON.stringify(JobPayloadCodec.encode(WRITTEN))).toBe(JSON.stringify(WRITTEN));
    });

    test("keys that read as array indexes come first, in numeric order, as a JavaScript object always orders them", () =>
    {
        const decoded = JobPayloadCodec.decode({ b: 1, "10": 2, a: 3, "2": 4, "02": 5 }) as Record<string, unknown>;

        // "02" is not an index, so it sorts as text, before "a".
        expect(Object.keys(decoded)).toEqual(["2", "10", "02", "a", "b"]);
    });

    test("keys outside ASCII sort by code unit too, an emoji's surrogate pair before a letter near the top of the basic plane", () =>
    {
        const decoded = JobPayloadCodec.decode({ "\u{1F642}": 1, "é": 2, z: 3, "Ａ": 4 }) as Record<string, unknown>;

        expect(Object.keys(decoded)).toEqual(["z", "é", "\u{1F642}", "Ａ"]);
    });

    test("a temporal value inside a sorted object is still rebuilt, and an empty object stays empty", () =>
    {
        const instant = Instant.fromIso("2026-11-12T09:00:00.000Z");
        const decoded = JobPayloadCodec.decode(JobPayloadCodec.encode({ zone: {}, at: instant })) as { readonly at: Instant; readonly zone: object };

        expect(Object.keys(decoded)).toEqual(["at", "zone"]);
        expect(decoded.at.equals(instant)).toBe(true);
        expect(decoded.zone).toEqual({});
    });
});

describe("JobPayloadCodec.encodeOwnFields() and decodeFields() — an event queued for a listener", () =>
{
    test("decodeFields() hands back an event's fields with their keys sorted, nested ones too, as decode() does", () =>
    {
        const event = new AccountOpenedEvent(7, { zeta: 1, alpha: 2 });
        const carried: unknown = PrototypeSafeJson.parse(JSON.stringify(JobPayloadCodec.encodeOwnFields(event, "AccountOpenedEvent")));
        const fields = JobPayloadCodec.decodeFields(carried, "AccountOpenedEvent") as Record<string, unknown>;

        expect(Object.keys(fields)).toEqual(Object.keys(event).toSorted());
        expect(Object.keys(fields["profile"] as object)).toEqual(["alpha", "zeta"]);
    });

    test("an event's own fields are encoded as a plain object, its class aside, and a getter on its prototype is not one of them", () =>
    {
        const event = new AccountOpenedEvent(7, { plan: "pro", seats: [1, 2] });
        const encoded = JobPayloadCodec.encodeOwnFields(event, "AccountOpenedEvent");

        expect(encoded).toEqual({
            eventId: event.eventId,
            occurredAt: { $voltis: "instant", value: event.occurredAt.toIso({ precision: IsoPrecision.Milliseconds }) },
            related: null,
            accountId: 7,
            profile: { plan: "pro", seats: [1, 2] },
        });
        expect(Object.keys(encoded as object)).not.toContain("label");
    });

    test("decodeFields() rebuilds the temporal fields encodeOwnFields() tagged", () =>
    {
        const event = new AccountOpenedEvent(7, { since: LocalDate.of(2026, 1, 2) });
        const carried: unknown = PrototypeSafeJson.parse(JSON.stringify(JobPayloadCodec.encodeOwnFields(event, "AccountOpenedEvent")));
        const fields = JobPayloadCodec.decodeFields(carried, "AccountOpenedEvent") as {
            readonly occurredAt: Instant;
            readonly profile: { readonly since: LocalDate };
        };

        expect(fields.occurredAt.equals(event.occurredAt)).toBe(true);
        expect(fields.profile.since.equals(LocalDate.of(2026, 1, 2))).toBe(true);
    });

    test("a refusal starts its path with the event's name and is worded for the listener, not the job", () =>
    {
        const event = new AccountOpenedEvent(7, { tiers: ["gold", new Ledger(5)] });
        const refusal = expectListenerRefusal(() => JobPayloadCodec.encodeOwnFields(event, "AccountOpenedEvent"), {
            path: "AccountOpenedEvent.profile.tiers[1]",
            reason: "class-instance",
            phrase: "it is a class instance. Carry plain data, such as a value object's own value, and rebuild the object inside the listener.",
        });

        expect(refusal.message).not.toContain("inside the job");
        expect(refusal.message).not.toContain("A job's payload");
    });

    test("a field that refers back to the event is a cycle, since the event itself is where the walk began", () =>
    {
        const event = new AccountOpenedEvent(7, null);

        event.related = { origin: event };

        expectListenerRefusal(() => JobPayloadCodec.encodeOwnFields(event, "AccountOpenedEvent"), {
            path: "AccountOpenedEvent.related.origin",
            reason: "cycle",
            phrase: "it refers back to itself.",
        });
    });

    test("an event's own symbol-keyed field, and an own accessor, are refused at the event and at the field", () =>
    {
        const withSymbol = Object.assign(new AccountOpenedEvent(1, null), { [Symbol("trace")]: "x" });
        const withAccessorField = Object.defineProperty(new AccountOpenedEvent(2, null), "total", { get: () => 3, enumerable: true });

        expectListenerRefusal(() => JobPayloadCodec.encodeOwnFields(withSymbol, "AccountOpenedEvent"), {
            path: "AccountOpenedEvent",
            reason: "symbol-key",
            phrase: "it has a symbol key, which JSON would drop.",
        });
        expectListenerRefusal(() => JobPayloadCodec.encodeOwnFields(withAccessorField, "AccountOpenedEvent"), {
            path: "AccountOpenedEvent.total",
            reason: "accessor",
            phrase: "it is a getter or a setter.",
        });
    });

    test("decodeFields() refuses a stored field it cannot read, in the listener's words, under the event's name", () =>
    {
        expectListenerRefusal(() => JobPayloadCodec.decodeFields({ occurredAt: { $voltis: "zoned", value: AT } }, "AccountOpenedEvent"), {
            path: "AccountOpenedEvent.occurredAt",
            reason: "unknown-tag",
            phrase: "it has a tag this code does not know",
        });
        expectListenerRefusal(() => JobPayloadCodec.decodeFields({ history: [{ $voltis: "instant", value: "not a time" }] }, "AccountOpenedEvent"), {
            path: "AccountOpenedEvent.history[0]",
            reason: "malformed-temporal",
            phrase: "it is a temporal value this code cannot read.",
        });
    });
});
