import { describe, expect, test } from "bun:test";

import { LogContextCapture } from "@voltis/modules/Logging/LogContextCapture";

/**
 * A log call's context, captured at the call: plain objects and arrays
 * are copied at every depth, a cycle copied once, while an `Error`, a
 * class instance, a `Map` or a `Date` travels by reference, since a
 * copy would lose what it is. An object carrying the request-owned
 * marker — a row or an entity the ORM handed out — is captured as a
 * plain copy of its own enumerable properties, read at the call.
 */

const REQUEST_OWNED_MARKER: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");

class Money
{
    public constructor(public readonly amount: number) {}
}

/** A class instance, so only the marker — never the plain-object rule — makes the capture copy it. */
class OwnedRow
{
    public constructor(public readonly id: number, public readonly title: string) {}
}

/** A stand-in for a request-owned object: answers the marker, and refuses every other read once `ended`. */
function requestOwnedStandIn(fields: OwnedRow, state: { ended: boolean }): object
{
    return new Proxy(fields, {
        get: function(target, property, receiver)
        {
            if (property === REQUEST_OWNED_MARKER)
            {
                return true;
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
});
