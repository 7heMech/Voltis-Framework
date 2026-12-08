import { LocalDate } from "voltis/datetime";

import { describe, expect, test } from "bun:test";

import { ErrorLogDetails } from "@voltis/modules/Logging/ErrorLogDetails";
import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import type { NormalisedLogRecord, SerialisedException } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";

/**
 * How every kind of value is written to a log. Both formatters write what
 * the normaliser hands back, so this file is where each kind's form is
 * pinned: values JSON has no form for written as text, collections and
 * class instances written with their contents and class, errors written
 * with their log details, and every limit and failure written as a
 * visible placeholder. The point it holds is that nothing a log call is
 * given is dropped, written as an empty object or as `null` when it was
 * something else, or able to make the record fail.
 */

const REQUEST_OWNED_MARKER: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");
const REQUEST_OWNED_REFUSAL: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.refusal");

class Money
{
    public constructor(public readonly amount: number, public readonly currency: string) {}
}

/** A class whose readable name lives only in its `displayName`, as in a minified build. */
class MangledName
{
    public static readonly displayName = "ReadableName";

    public readonly label = "kept";
}

class PaymentDeclinedError extends Error
{
    public readonly orderId: number;

    public constructor(orderId: number, options?: { cause?: unknown })
    {
        super("The payment was declined.", options);
        this.name = "PaymentDeclinedError";
        this.orderId = orderId;
    }
}

function normalisedRecord(value: unknown): NormalisedLogRecord
{
    return LogValueNormaliser.normalise(value) as NormalisedLogRecord;
}

function normalisedError(value: unknown): SerialisedException
{
    return LogValueNormaliser.normalise(value) as unknown as SerialisedException;
}

/** Nests a plain object `depth` objects deep, the deepest holding `{ leaf: true }`. */
function nestedObjects(depth: number): Record<string, unknown>
{
    let nested: Record<string, unknown> = { leaf: true };

    for (let level = 1; level < depth; level += 1)
    {
        nested = { inner: nested };
    }

    return nested;
}

/**
 * An object a request owns, as the ORM hands one out: it answers the
 * marker and the refusal key (with `refusal`) without listing either
 * among its own enumerable properties.
 */
function requestOwnedStandIn(fields: object, refusal: string | null): object
{
    return Object.defineProperties(fields, {
        [REQUEST_OWNED_MARKER]: { value: true, enumerable: false },
        [REQUEST_OWNED_REFUSAL]: { value: refusal, enumerable: false },
    });
}

describe("LogValueNormaliser", () => {
    describe("values JSON holds as they are", () => {
        test("writes a string, a boolean, null and a finite number unchanged", () => {
            expect(LogValueNormaliser.normalise("text")).toBe("text");
            expect(LogValueNormaliser.normalise(false)).toBe(false);
            expect(LogValueNormaliser.normalise(null)).toBeNull();
            expect(LogValueNormaliser.normalise(-12.5)).toBe(-12.5);
        });
    });

    describe("values JSON has no form for, written as text", () => {
        test("writes NaN and the infinities by name, never as null", () => {
            expect(LogValueNormaliser.normalise(Number.NaN)).toBe("[NaN]");
            expect(LogValueNormaliser.normalise(Number.POSITIVE_INFINITY)).toBe("[Infinity]");
            expect(LogValueNormaliser.normalise(Number.NEGATIVE_INFINITY)).toBe("[-Infinity]");
        });

        test("writes undefined as a placeholder, and keeps the key of a property holding it", () => {
            expect(LogValueNormaliser.normalise(undefined)).toBe("[undefined]");
            expect(LogValueNormaliser.normalise({ userId: undefined })).toEqual({ userId: "[undefined]" });
        });

        test("writes a bigint as its exact digits, past the safe-integer range", () => {
            expect(LogValueNormaliser.normalise(9007199254740993n)).toBe("9007199254740993");
            expect(LogValueNormaliser.normalise({ orderId: -42n })).toEqual({ orderId: "-42" });
        });

        test("writes a symbol with its description", () => {
            expect(LogValueNormaliser.normalise(Symbol("token"))).toBe("Symbol(token)");
            expect(LogValueNormaliser.normalise(Symbol())).toBe("Symbol()");
        });

        test("writes a function by name, and a class as a class", () => {
            function retryPayment(): number
            {
                return 1;
            }

            expect(LogValueNormaliser.normalise(retryPayment)).toBe("[Function: retryPayment]");
            expect(LogValueNormaliser.normalise(Money)).toBe("[Class: Money]");
            expect(LogValueNormaliser.normalise({ handler: () => 1 })).toEqual({ handler: "[Function: handler]" });
            expect(LogValueNormaliser.normalise([() => 1])).toEqual(["[Function]"]);
        });

        test("names a function or class by its own displayName, which survives a minified build", () => {
            expect(LogValueNormaliser.normalise(MangledName)).toBe("[Class: ReadableName]");
        });
    });

    describe("objects with a text form", () => {
        test("writes a Date as its ISO text, and an invalid one as a placeholder saying so", () => {
            expect(LogValueNormaliser.normalise(new Date(0))).toBe("1970-01-01T00:00:00.000Z");
            expect(LogValueNormaliser.normalise(new Date("not a date"))).toBe("[Invalid Date]");
        });

        test("writes an object with toJSON() as what it returns, never its internal fields", () => {
            expect(LogValueNormaliser.normalise(LocalDate.of(2026, 12, 7))).toBe("2026-12-07");
            expect(LogValueNormaliser.normalise(new URL("https://example.com/orders?page=2"))).toBe("https://example.com/orders?page=2");
        });

        test("writes what toJSON() returns by these same rules, so a bigint inside it is kept", () => {
            const custom = { toJSON: function() { return { total: 12n, at: new Date(0) }; } };

            expect(LogValueNormaliser.normalise(custom)).toEqual({ total: "12", at: "1970-01-01T00:00:00.000Z" });
        });

        test("writes a RegExp as its source and a boxed primitive as its value", () => {
            expect(LogValueNormaliser.normalise(/order-\d+/gu)).toBe("/order-\\d+/gu");
            expect(LogValueNormaliser.normalise(Object(5))).toBe(5);
            expect(LogValueNormaliser.normalise(Object("text"))).toBe("text");
        });
    });

    describe("collections", () => {
        test("writes an array's items, a hole as undefined", () => {
            expect(LogValueNormaliser.normalise([1, , "three"])).toEqual([1, "[undefined]", "three"]);
        });

        test("writes a Map as its class and its entries, an object key included", () => {
            const lookup = new Map<unknown, unknown>([["a", 1], [{ id: 2 }, 3n]]);

            expect(LogValueNormaliser.normalise(lookup)).toEqual({ "@class": "Map", entries: [["a", 1], [{ id: 2 }, "3"]] });
        });

        test("writes a Set as its class and its values", () => {
            expect(LogValueNormaliser.normalise(new Set([1, "two"]))).toEqual({ "@class": "Set", values: [1, "two"] });
        });

        test("writes a typed array or a Buffer as its class, its length and its values, never one key per byte", () => {
            expect(LogValueNormaliser.normalise(new Uint8Array([1, 2, 3]))).toEqual({ "@class": "Uint8Array", length: 3, values: [1, 2, 3] });
            expect(LogValueNormaliser.normalise(Buffer.from("ab"))).toEqual({ "@class": "Buffer", length: 2, values: [97, 98] });
            expect(LogValueNormaliser.normalise(new BigInt64Array([5n]))).toEqual({ "@class": "BigInt64Array", length: 1, values: ["5"] });
        });

        test("writes an ArrayBuffer and a DataView as their class and their length in bytes", () => {
            const buffer = new ArrayBuffer(8);

            expect(LogValueNormaliser.normalise(buffer)).toEqual({ "@class": "ArrayBuffer", byteLength: 8 });
            expect(LogValueNormaliser.normalise(new DataView(buffer))).toEqual({ "@class": "DataView", byteLength: 8 });
        });

        test("writes a File with its name, size, type and last change, and a Blob with its size and type, never their contents", () => {
            const file = new File(["hello"], "notes.txt", { type: "text/plain", lastModified: 0 });
            const blob = new Blob(["a,b"], { type: "text/csv" });

            const writtenFile = normalisedRecord(file);

            expect(writtenFile).toMatchObject({ "@class": "File", name: "notes.txt", size: 5, lastModified: "1970-01-01T00:00:00.000Z" });
            expect(String(writtenFile["type"])).toStartWith("text/plain");
            expect(JSON.stringify(writtenFile)).not.toContain("hello");
            expect(normalisedRecord(blob)).toMatchObject({ "@class": "Blob", size: 3 });
            expect(normalisedRecord(blob)["name"]).toBeUndefined();
        });

        test("writes a File inside FormData, as a form a browser sent holds one", () => {
            const form = new FormData();
            form.set("title", "Notes");
            form.set("attachment", new File(["hello"], "notes.txt", { type: "text/plain" }));

            const written = JSON.stringify(LogValueNormaliser.normalise(form));

            expect(written).toContain('"title":"Notes"');
            expect(written).toContain('"name":"notes.txt"');
        });

        test("writes a Promise, a WeakMap, a WeakSet and a WeakRef, whose contents cannot be read, by kind", () => {
            expect(LogValueNormaliser.normalise(Promise.resolve(1))).toBe("[Promise]");
            expect(LogValueNormaliser.normalise(new WeakMap())).toBe("[WeakMap]");
            expect(LogValueNormaliser.normalise(new WeakSet())).toBe("[WeakSet]");
            expect(LogValueNormaliser.normalise(new WeakRef({}))).toBe("[WeakRef]");
        });
    });

    describe("objects", () => {
        test("writes a plain object, and one with no prototype, as their own enumerable properties", () => {
            const bare: Record<string, unknown> = Object.create(null);
            bare["id"] = 1;

            expect(LogValueNormaliser.normalise({ id: 1, tags: ["a"] })).toEqual({ id: 1, tags: ["a"] });
            expect(LogValueNormaliser.normalise(bare)).toEqual({ id: 1 });
        });

        test("writes a class instance with its class name first, under @class", () => {
            const written = normalisedRecord(new Money(5, "GBP"));

            expect(written).toEqual({ "@class": "Money", amount: 5, currency: "GBP" });
            expect(Object.keys(written)[0]).toBe("@class");
        });

        test("names a class instance by its class's displayName, which survives a minified build", () => {
            expect(LogValueNormaliser.normalise(new MangledName())).toEqual({ "@class": "ReadableName", label: "kept" });
        });

        test("keeps the class name when an instance has a property called @class itself", () => {
            const instance = Object.assign(new Money(5, "GBP"), { "@class": "Forged" });

            expect(normalisedRecord(instance)["@class"]).toBe("Money");
        });

        test("writes a class that keeps its data in private fields as what its toJSON() returns, as the docs advise", () => {
            class Account
            {
                #balance = 120n;

                public get balance(): bigint
                {
                    return this.#balance;
                }

                public toJSON(): Record<string, unknown>
                {
                    return { balance: this.#balance };
                }
            }

            class AccountWithoutToJson
            {
                #balance = 120n;

                public get balance(): bigint
                {
                    return this.#balance;
                }
            }

            expect(LogValueNormaliser.normalise(new Account())).toEqual({ balance: "120" });
            expect(LogValueNormaliser.normalise(new AccountWithoutToJson())).toEqual({ "@class": "AccountWithoutToJson" });
        });

        test("writes a symbol-keyed property under its description, and leaves a non-enumerable one out", () => {
            const value = { [Symbol("tenant")]: "acme" };
            Object.defineProperty(value, "hidden", { value: "secret", enumerable: false });

            expect(LogValueNormaliser.normalise(value)).toEqual({ "Symbol(tenant)": "acme" });
        });
    });

    describe("errors", () => {
        test("writes an error's name, message, own fields as properties, and stack frames", () => {
            const written = normalisedError(new PaymentDeclinedError(42));

            expect(written.name).toBe("PaymentDeclinedError");
            expect(written.message).toBe("The payment was declined.");
            expect(written.properties).toEqual({ orderId: 42 });
            expect(written.stack.length).toBeGreaterThan(0);
        });

        test("writes a system error's code, errno and syscall", () => {
            const systemError = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), {
                code: "ECONNREFUSED",
                errno: -61,
                syscall: "connect",
            });

            expect(normalisedError(systemError).properties).toEqual({ code: "ECONNREFUSED", errno: -61, syscall: "connect" });
        });

        test("never repeats name, message, stack or cause among the properties, whatever the error sets as fields", () => {
            const error = Object.assign(new Error("outer"), { cause: new Error("inner") });

            const written = normalisedError(error);

            expect(written.properties).toBeUndefined();
            expect(written.cause?.message).toBe("inner");
        });

        test("writes an error's cause chain, a value that is not an error as its text", () => {
            const written = normalisedError(new PaymentDeclinedError(1, { cause: { gatewayCode: 51n } }));

            expect(written.cause).toEqual({ name: "NonErrorThrown", message: '{"gatewayCode":"51"}', stack: [] });
        });

        test("writes the errors an AggregateError gathers", () => {
            const written = normalisedError(new AggregateError([new Error("first"), "second"], "Two refunds failed."));

            expect(written.errors?.map((gathered) => gathered.message)).toEqual(["first", "second"]);
        });

        test("writes an error nested in an object, and one an error's property holds", () => {
            const written = normalisedRecord({ failure: new PaymentDeclinedError(7, { cause: new Error("gateway") }) });
            const failure = written["failure"] as unknown as SerialisedException;

            expect(failure.properties).toEqual({ orderId: 7 });
            expect(failure.cause?.message).toBe("gateway");
        });

        test("leaves out the properties an error's log details leave out, and keeps only those it is limited to", () => {
            const leftOut = ErrorLogDetails.leaveOut(Object.assign(new Error("x"), { email: "a@example.com", code: "E1" }), ["email"]);
            const limited = ErrorLogDetails.limitTo(Object.assign(new Error("y"), { detail: "row values", code: "23505" }), ["code"]);

            expect(normalisedError(leftOut).properties).toEqual({ code: "E1" });
            expect(normalisedError(limited).properties).toEqual({ code: "23505" });
        });

        test("replaces a circular cause chain with a CircularCause entry", () => {
            const first = new Error("first");
            const second = new Error("second", { cause: first });
            Object.defineProperty(first, "cause", { value: second });

            expect(normalisedError(first).cause?.cause?.name).toBe("CircularCause");
        });
    });

    describe("limits, each written as a visible placeholder", () => {
        test("writes an object that contains itself as [Circular: Name] where it recurs", () => {
            const order: Record<string, unknown> = { id: 1 };
            order["self"] = order;

            expect(LogValueNormaliser.normalise(order)).toEqual({ id: 1, self: "[Circular: Object]" });
        });

        test("writes an object that appears twice, without containing itself, both times", () => {
            const shared = { id: 1 };

            expect(LogValueNormaliser.normalise({ first: shared, second: shared })).toEqual({ first: { id: 1 }, second: { id: 1 } });
        });

        test("writes objects up to the depth limit, and the next one as a placeholder naming it", () => {
            const withinLimit = JSON.stringify(LogValueNormaliser.normalise(nestedObjects(LogValueNormaliser.MAXIMUM_DEPTH)));
            const pastLimit = JSON.stringify(LogValueNormaliser.normalise(nestedObjects(LogValueNormaliser.MAXIMUM_DEPTH + 1)));

            expect(withinLimit).toContain('"leaf":true');
            expect(pastLimit).not.toContain('"leaf":true');
            expect(pastLimit).toContain(`"[Nested more than ${LogValueNormaliser.MAXIMUM_DEPTH} objects deep: Object]"`);
        });

        test("writes items up to the collection limit and counts the rest", () => {
            const limit = LogValueNormaliser.MAXIMUM_ITEMS_PER_COLLECTION;
            const array = Array.from({ length: limit + 2 }, (_, index) => index);

            const written = LogValueNormaliser.normalise(array) as readonly unknown[];

            expect(written).toHaveLength(limit + 1);
            expect(written[limit - 1]).toBe(limit - 1);
            expect(written[limit]).toBe("[2 more items not shown]");
        });

        test("writes properties up to the collection limit and counts the rest, singular for one", () => {
            const limit = LogValueNormaliser.MAXIMUM_ITEMS_PER_COLLECTION;
            const wide = Object.fromEntries(Array.from({ length: limit + 1 }, (_, index) => [`key${index}`, index]));

            const written = normalisedRecord(wide);

            expect(Object.keys(written)).toHaveLength(limit + 1);
            expect(written["[more properties]"]).toBe("[1 more property not shown]");
        });

        test("counts the entries of a Map and the values of a Set past the limit", () => {
            const limit = LogValueNormaliser.MAXIMUM_ITEMS_PER_COLLECTION;
            const lookup = new Map(Array.from({ length: limit + 3 }, (_, index) => [index, index]));
            const members = new Set(Array.from({ length: limit + 3 }, (_, index) => index));

            expect((normalisedRecord(lookup)["entries"] as readonly unknown[]).at(-1)).toBe("[3 more items not shown]");
            expect((normalisedRecord(members)["values"] as readonly unknown[]).at(-1)).toBe("[3 more items not shown]");
        });
    });

    describe("values that throw when read", () => {
        test("writes a getter that throws as [Unreadable: …] and still writes the other properties", () => {
            const value = {
                id: 1,
                get total(): number
                {
                    throw new RangeError("total is not loaded");
                },
            };

            expect(LogValueNormaliser.normalise(value)).toEqual({ id: 1, total: "[Unreadable: RangeError: total is not loaded]" });
        });

        test("writes an object whose toJSON() throws as [Unreadable: …]", () => {
            const value = { toJSON: function() { throw new Error("cannot serialise"); } };

            expect(LogValueNormaliser.normalise(value)).toBe("[Unreadable: Error: cannot serialise]");
        });

        test("writes a revoked proxy as [Unreadable: …] instead of throwing", () => {
            const { proxy, revoke } = Proxy.revocable({}, {});
            revoke();

            expect(String(normalisedRecord({ proxy: proxy })["proxy"])).toStartWith("[Unreadable: ");
        });

        test("writes an error whose name getter throws, with the rest of the error", () => {
            const error = new Error("still written");
            Object.defineProperty(error, "name", { get: function() { throw new Error("no name"); } });

            const written = normalisedError(error);

            expect(written.name).toBe("[Unreadable: Error: no name]");
            expect(written.message).toBe("still written");
        });
    });

    describe("objects a request owns", () => {
        test("writes an object the code running here may not read as the placeholder it answers", () => {
            const placeholder = "[a row of table 'posts', which belongs to another request]";

            expect(LogValueNormaliser.normalise({ post: requestOwnedStandIn({ id: 1 }, placeholder) })).toEqual({ post: placeholder });
        });

        test("writes one the code running here may read as its properties", () => {
            const written = normalisedRecord({ post: requestOwnedStandIn({ id: 1 }, null) });

            expect(written["post"]).toEqual({ id: 1 });
        });
    });

    describe("toText and normaliseRecord", () => {
        test("toText gives a string as it is and anything else as its JSON", () => {
            expect(LogValueNormaliser.toText("message")).toBe("message");
            expect(LogValueNormaliser.toText({ id: 1n })).toBe('{"id":"1"}');
            expect(LogValueNormaliser.toText(undefined)).toBe("[undefined]");
        });

        test("normaliseRecord writes each of a context's values, undefined ones included", () => {
            expect(LogValueNormaliser.normaliseRecord({ userId: undefined, at: new Date(0) })).toEqual({
                userId: "[undefined]",
                at: "1970-01-01T00:00:00.000Z",
            });
        });

        test("normaliseRecord writes a context that holds itself with the cycle marked", () => {
            const context: Record<string, unknown> = { id: 1 };
            context["self"] = context;

            expect(LogValueNormaliser.normaliseRecord(context)).toEqual({ id: 1, self: "[Circular: Object]" });
        });
    });

    describe("telling a written error from a plain object", () => {
        test.each([
            ["an error given to normaliseThrown", () => LogValueNormaliser.normaliseThrown(new Error("boom"))],
            ["a value that is no error, given to normaliseThrown", () => LogValueNormaliser.normaliseThrown("just text")],
            ["an error at the top of a record", () => LogValueNormaliser.normaliseRecord({ error: new Error("boom") })["error"]],
            ["an error nested in a list", () => (LogValueNormaliser.normalise([new Error("boom")]) as readonly unknown[])[0]],
            ["an error's cause", () => LogValueNormaliser.normaliseThrown(new Error("outer", { cause: new Error("inner") })).cause],
            ["a cause that is no error", () => LogValueNormaliser.normaliseThrown(new Error("outer", { cause: "text" })).cause],
            ["an error an AggregateError gathers", () => LogValueNormaliser.normaliseThrown(new AggregateError([new Error("one")], "all")).errors?.[0]],
        ])("isSerialisedException() is true for %s", (_case, write) => {
            expect(LogValueNormaliser.isSerialisedException(write())).toBe(true);
        });

        test("isSerialisedException() is true for the placeholder a circular cause chain is written as", () => {
            const first = new Error("first");
            const second = new Error("second", { cause: first });

            first.cause = second;

            const circularCause = LogValueNormaliser.normaliseThrown(first).cause?.cause;

            expect(circularCause?.name).toBe("CircularCause");
            expect(LogValueNormaliser.isSerialisedException(circularCause)).toBe(true);
        });

        test.each([
            ["a plain object with an error's keys", { name: "Error", message: "boom", stack: [] }],
            ["a live Error", new Error("boom")],
            ["null", null],
            ["undefined", undefined],
            ["a string", "Error: boom"],
            ["a number", 1],
            ["a list", []],
            ["an empty object", {}],
        ])("isSerialisedException() is false for %s", (_case, value) => {
            expect(LogValueNormaliser.isSerialisedException(value)).toBe(false);
        });

        test("the mark is never written: it is no key of the error, and its JSON holds nothing more", () => {
            const serialised = LogValueNormaliser.normaliseThrown(Object.assign(new Error("boom"), { code: "E1" }));

            expect(Object.keys(serialised)).toEqual(["name", "message", "properties", "stack"]);
            expect(Object.keys(JSON.parse(JSON.stringify(serialised)))).toEqual(["name", "message", "properties", "stack"]);
            expect(Object.getOwnPropertySymbols(serialised).every((symbol) => Object.prototype.propertyIsEnumerable.call(serialised, symbol) === false)).toBe(true);
        });

        test("a copy made by spreading a written error is no longer recognised, until it is marked", () => {
            const copy: SerialisedException = { ...LogValueNormaliser.normaliseThrown(new Error("boom")) };

            expect(LogValueNormaliser.isSerialisedException(copy)).toBe(false);
            expect(LogValueNormaliser.markAsSerialisedException(copy)).toBe(copy);
            expect(LogValueNormaliser.isSerialisedException(copy)).toBe(true);
        });

        test("marking a written error a second time changes nothing and does not throw", () => {
            const serialised = LogValueNormaliser.normaliseThrown(new Error("boom"));

            expect(LogValueNormaliser.markAsSerialisedException(serialised)).toBe(serialised);
            expect(LogValueNormaliser.isSerialisedException(serialised)).toBe(true);
        });

        test("a written record read back through the normaliser keeps each error's fields", () => {
            const written = LogValueNormaliser.normaliseRecord({ error: Object.assign(new Error("boom"), { code: "E1" }), count: 2 });

            expect(LogValueNormaliser.normaliseRecord(written)).toEqual(written);
        });
    });
});
