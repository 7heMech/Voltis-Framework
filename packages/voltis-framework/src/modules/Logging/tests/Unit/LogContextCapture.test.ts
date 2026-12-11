import { describe, expect, test } from "bun:test";

import { ErrorLogDetails } from "#voltis/modules/Logging/ErrorLogDetails";
import { LogContextCapture } from "#voltis/modules/Logging/LogContextCapture";

/**
 * A log call's context, captured at the call: plain objects and arrays
 * are copied at every depth, a cycle copied once, while an `Error`, a
 * class instance, a `Map` or a `Date` travels by reference, since a
 * copy would lose what it is. An object carrying the request-owned
 * marker — a row or an entity the ORM handed out — is captured as a
 * plain copy of its own enumerable properties, read at the call, and
 * so is a class instance holding one, which the formatters would read
 * later, and a `Map` or a `Set` it owns is captured as a copy of its
 * entries; one the calling code may not read is captured as the
 * placeholder it answers for its refusal key, so the call never
 * throws. An `Error` is kept unless what the formatters write of it (its
 * own enumerable properties, its cause, its gathered errors) holds such
 * an object; then it is captured as a copy of the same class, with that
 * object copied at the call.
 */

const REQUEST_OWNED_MARKER: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");
const REQUEST_OWNED_REFUSAL: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.refusal");

/** The placeholder a refused stand-in answers, as the ORM's own objects word it. */
const PLACEHOLDER = "[a row of table 'posts', which belongs to another request]";

class Money
{
    public constructor(public readonly amount: number) {}
}

/** A class instance, so only the marker — never the plain-object rule — makes the capture copy it. */
class OwnedRow
{
    public constructor(public readonly id: number, public readonly title: string) {}
}

/**
 * A stand-in for a request-owned object: answers the marker, and the
 * refusal key with `state.refusal` when it holds one, and refuses every
 * other read once `ended`.
 */
function requestOwnedStandIn(fields: OwnedRow, state: { ended: boolean; refusal?: string | null }): object
{
    return new Proxy(fields, {
        get: function(target, property, receiver)
        {
            if (property === REQUEST_OWNED_MARKER)
            {
                return true;
            }

            if (property === REQUEST_OWNED_REFUSAL && state.refusal !== undefined)
            {
                return state.refusal;
            }

            if (state.ended)
            {
                throw new Error("read after the request ended");
            }

            return Reflect.get(target, property, receiver);
        },
        has: function(target, property)
        {
            return property === REQUEST_OWNED_MARKER || Reflect.has(target, property);
        },
        ownKeys: function(target)
        {
            if (state.ended)
            {
                throw new Error("read after the request ended");
            }

            return Reflect.ownKeys(target);
        },
        getOwnPropertyDescriptor: function(target, property)
        {
            if (state.ended)
            {
                throw new Error("read after the request ended");
            }

            return Reflect.getOwnPropertyDescriptor(target, property);
        },
    });
}

/**
 * A Map or a Set that answers the request-owned marker, and the refusal
 * key with `refusal`, as a collection an entity of a request holds does.
 */
function markedCollection<CollectionType extends Map<unknown, unknown> | Set<unknown>>(collection: CollectionType, refusal: string | null): CollectionType
{
    return Object.assign(collection, { [REQUEST_OWNED_MARKER]: true, [REQUEST_OWNED_REFUSAL]: refusal });
}

/** A class whose instances hold what they are given, as a page holds its rows. */
class Envelope
{
    public constructor(public readonly items: readonly unknown[], public readonly label: string) {}
}

/** An error carrying a field, as a domain exception may carry what it was about. */
class OrderRejectedError extends Error
{
    public constructor(public readonly order: object)
    {
        super("The order was rejected.");
        this.name = "OrderRejectedError";
    }
}

describe("LogContextCapture", () => {
    test("copies plain objects and arrays at every depth, so a later change to the original does not reach the capture", () => {
        const original = { user: { id: 1, tags: ["a", { nested: "b" }] }, count: 1 };

        const captured = LogContextCapture.capture(original) as typeof original;

        original.user.id = 2;
        original.user.tags.push("c");
        (original.user.tags[1] as { nested: string }).nested = "changed";

        expect(captured).toEqual({ user: { id: 1, tags: ["a", { nested: "b" }] }, count: 1 });
        expect(captured.user).not.toBe(original.user);
        expect(captured.user.tags).not.toBe(original.user.tags);
    });

    test("keeps primitives as they are, and an empty context as an empty object", () => {
        expect(LogContextCapture.capture({ a: 1, b: "two", c: null, d: undefined, e: true, f: 10n })).toEqual({ a: 1, b: "two", c: null, d: undefined, e: true, f: 10n });
        expect(LogContextCapture.capture({})).toEqual({});
    });

    test("carries an Error, a class instance, a Map, a Set, a Date and bytes by reference, since a copy would lose what they are", () => {
        const error = new Error("failed", { cause: new Error("root") });
        const money = new Money(5);
        const map = new Map([["k", "v"]]);
        const set = new Set([1]);
        const date = new Date(0);
        const bytes = new Uint8Array([1, 2]);

        const captured = LogContextCapture.capture({ error, money, map, set, date, bytes }) as Record<string, unknown>;

        expect(captured.error).toBe(error);
        expect(captured.money).toBe(money);
        expect(captured.map).toBe(map);
        expect(captured.set).toBe(set);
        expect(captured.date).toBe(date);
        expect(captured.bytes).toBe(bytes);
    });

    test("captures a request-owned Map or Set as a copy of its entries, a Map's values copied and its keys and a Set's members kept", () => {
        const keyObject = { id: 1 };
        const value = { since: "2020" };
        const roles = markedCollection(new Map<unknown, unknown>([[keyObject, value]]), null);
        const members = markedCollection(new Set<unknown>(["ann", keyObject]), null);

        const captured = LogContextCapture.capture({ roles, members }) as { readonly roles: Map<unknown, unknown>; readonly members: Set<unknown> };

        value.since = "changed";
        roles.clear();
        members.clear();

        expect([...captured.roles.keys()]).toEqual([keyObject]);
        expect(captured.roles.get(keyObject)).toEqual({ since: "2020" });
        expect([...captured.members]).toEqual(["ann", keyObject]);
        expect(REQUEST_OWNED_MARKER in captured.roles).toBe(false);
    });

    test("captures a request-owned Map or Set the calling code may not read as the placeholder it answers", () => {
        const roles = markedCollection(new Map([["lead", "ann"]]), PLACEHOLDER);

        expect(LogContextCapture.capture({ roles })).toEqual({ roles: PLACEHOLDER });
    });

    test("copies a cycle once, so a self-referencing context is captured without recursing forever", () => {
        const original: Record<string, unknown> = { name: "loop" };

        original.self = original;
        original.list = [original];

        const captured = LogContextCapture.capture(original) as Record<string, unknown>;

        expect(captured.self).toBe(captured);
        expect((captured.list as unknown[])[0]).toBe(captured);
        expect(captured).not.toBe(original);
    });

    test("copies a null-prototype object as a plain object", () => {
        const bare = Object.create(null) as Record<string, unknown>;

        bare.key = "value";

        expect(LogContextCapture.capture({ bare })).toEqual({ bare: { key: "value" } });
    });

    test("captures a request-owned object as a plain copy of its own properties, read at the call, so the record formats after its request ended", () => {
        const state = { ended: false };
        const row = requestOwnedStandIn(new OwnedRow(1, "First"), state);

        const captured = LogContextCapture.capture({ row, nested: { row } }) as { row: Record<string, unknown>; nested: { row: Record<string, unknown> } };

        state.ended = true;

        expect(captured.row).toEqual({ id: 1, title: "First" });
        expect(captured.nested.row).toEqual({ id: 1, title: "First" });
        expect(REQUEST_OWNED_MARKER in captured.row).toBe(false);
        expect(JSON.stringify(captured)).toBe('{"row":{"id":1,"title":"First"},"nested":{"row":{"id":1,"title":"First"}}}');
    });

    test("captures a request-owned object the calling code may not read as the placeholder it answers, reading nothing else from it", () => {
        const row = requestOwnedStandIn(new OwnedRow(1, "First"), { ended: true, refusal: PLACEHOLDER });

        const captured = LogContextCapture.capture({ row, nested: { rows: [row] } });

        expect(captured).toEqual({ row: PLACEHOLDER, nested: { rows: [PLACEHOLDER] } });
    });

    test("captures a request-owned array the calling code may not read as the placeholder it answers, asking before it copies any element, so the call never throws", () => {
        const refusedArray = new Proxy(["First", "Second"], {
            get: function(_target, property)
            {
                if (property === REQUEST_OWNED_MARKER)
                {
                    return true;
                }

                if (property === REQUEST_OWNED_REFUSAL)
                {
                    return PLACEHOLDER;
                }

                throw new Error("read after the request ended");
            },
            has: function(_target, property)
            {
                return property === REQUEST_OWNED_MARKER;
            },
        });

        expect(LogContextCapture.capture({ titles: refusedArray, nested: { titles: [refusedArray] } })).toEqual({ titles: PLACEHOLDER, nested: { titles: [PLACEHOLDER] } });
    });

    test("copies a request-owned array the calling code may read element by element, as any other array", () => {
        const readableArray = Object.assign(["First", { id: 2 }], { [REQUEST_OWNED_MARKER]: true, [REQUEST_OWNED_REFUSAL]: null });

        const captured = LogContextCapture.capture({ titles: readableArray }) as { readonly titles: unknown[] };

        expect(captured.titles).toEqual(["First", { id: 2 }]);
        expect(Array.isArray(captured.titles) && REQUEST_OWNED_MARKER in captured.titles).toBe(false);
    });

    test("captures a class instance holding such an object as a copy with the placeholder in its place", () => {
        const row = requestOwnedStandIn(new OwnedRow(1, "First"), { ended: true, refusal: PLACEHOLDER });

        const captured = LogContextCapture.capture({ envelope: new Envelope([row], "page one") }) as { readonly envelope: unknown };

        expect(captured.envelope).toEqual({ items: [PLACEHOLDER], label: "page one" });
    });

    test("copies a request-owned object whose refusal key answers null, since only a placeholder string means the read is refused", () => {
        const row = requestOwnedStandIn(new OwnedRow(1, "First"), { ended: false, refusal: null });

        expect(LogContextCapture.capture({ row })).toEqual({ row: { id: 1, title: "First" } });
    });

    test("captures a class instance that holds a request-owned object, at any depth, as a plain copy of its own properties, so nothing reads the row later", () => {
        const state = { ended: false };
        const row = requestOwnedStandIn(new OwnedRow(1, "First"), state);
        const envelope = new Envelope([{ wrapped: row }], "page one");

        const captured = LogContextCapture.capture({ envelope }) as { readonly envelope: unknown };

        state.ended = true;

        expect(captured.envelope).not.toBeInstanceOf(Envelope);
        expect(captured.envelope).toEqual({ items: [{ wrapped: { id: 1, title: "First" } }], label: "page one" });
        expect(JSON.stringify(captured)).toBe('{"envelope":{"items":[{"wrapped":{"id":1,"title":"First"}}],"label":"page one"}}');
    });

    test("keeps a class instance that holds no request-owned object by reference, cycles included", () => {
        const envelope = new Envelope([new Money(5)], "no rows");
        const loopingEnvelope = new Envelope([], "loops");

        (loopingEnvelope.items as unknown[]).push(loopingEnvelope);

        const captured = LogContextCapture.capture({ envelope, loopingEnvelope }) as Record<string, unknown>;

        expect(captured.envelope).toBe(envelope);
        expect(captured.loopingEnvelope).toBe(loopingEnvelope);
    });

    test("keeps a value that throws as it is read as a placeholder naming the failure, so the log call never throws", () => {
        // The default exception handlers log whatever was thrown, and a
        // revoked proxy throws on every read; the call that logs it is
        // handling another failure and must not become a second one.
        const { proxy, revoke } = Proxy.revocable({}, {});
        revoke();

        const captured = LogContextCapture.capture({ error: proxy, requestId: "r-1" }) as Record<string, unknown>;

        expect(String(captured["error"])).toStartWith("[Unreadable: TypeError");
        expect(captured["requestId"]).toBe("r-1");
    });

    test("keeps an Error by reference when nothing the formatters write of it holds a request-owned object", () => {
        const error = new OrderRejectedError({ id: 1 });

        expect((LogContextCapture.capture({ error }) as { readonly error: unknown }).error).toBe(error);
    });

    test("captures an Error whose field holds a request-owned object as a copy of the same class, the object read at the call", () => {
        // The formatters write an error's own properties when the queue
        // drains, by when the request may have ended and the row refuse
        // every read.
        const state = { ended: false };
        const error = new OrderRejectedError(requestOwnedStandIn(new OwnedRow(1, "First"), state));

        const captured = (LogContextCapture.capture({ error }) as { readonly error: OrderRejectedError }).error;
        state.ended = true;

        expect(captured).not.toBe(error);
        expect(captured).toBeInstanceOf(OrderRejectedError);
        expect(captured.name).toBe("OrderRejectedError");
        expect(captured.message).toBe("The order was rejected.");
        expect(captured.stack).toBe(error.stack);
        expect(captured.order).toEqual({ id: 1, title: "First" });
    });

    test("copies a request-owned object an Error reaches through its cause", () => {
        const state = { ended: false };
        const cause = new OrderRejectedError(requestOwnedStandIn(new OwnedRow(2, "Second"), state));
        const error = new Error("Checkout failed.", { cause: cause });

        const captured = (LogContextCapture.capture({ error }) as { readonly error: Error }).error;
        state.ended = true;

        expect(captured).not.toBe(error);
        expect((captured.cause as OrderRejectedError).order).toEqual({ id: 2, title: "Second" });
        expect(Object.getOwnPropertyDescriptor(captured, "cause")?.enumerable).toBe(false);
    });

    test("keeps an Error's log details declaration on its copy, so a field left out of the log stays out", () => {
        const error = ErrorLogDetails.leaveOut(
            new OrderRejectedError(requestOwnedStandIn(new OwnedRow(3, "Third"), { ended: false })),
            ["order"]
        );

        const captured = (LogContextCapture.capture({ error }) as { readonly error: Error }).error;

        expect(captured).not.toBe(error);
        expect(ErrorLogDetails.isLogged(captured, "order")).toBe(false);
    });
});
