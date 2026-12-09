import { describe, expect, test } from "bun:test";

import { InputViewFreezer } from "@voltis/modules/Http/Inputs/InputViewFreezer";
import { SchemaGuidedCoercer } from "@voltis/modules/Http/Inputs/SchemaGuidedCoercer";
import { v } from "@voltis/modules/Validation/Helpers/v";

// ---------------------------------------------------------------------------
// Scope: the schema-guided walk in ISOLATION — which leaves coerce, which pass
// through, and the freshness / prototype-safety guarantees of the returned
// tree. The full string→number / string→boolean token matrices are owned by
// `InputValueCoercer.test.ts` (the walker delegates to it per leaf), and the
// end-to-end `request.validate(...)` dispatch over real form bodies is owned
// by `HttpRequest.test.ts` — neither is re-tested here.
// ---------------------------------------------------------------------------

/**
 * Build a view the way the real form path does: a null-prototype record,
 * deep-frozen through the framework's own freezer. The walker must never
 * rely on the input being mutable, and the freshness tests below rely on
 * the input genuinely being the frozen shape `body.all()` returns.
 */
function frozenView(entries: Record<string, unknown>): Readonly<Record<string, unknown>>
{
    const view: Record<string, unknown> = Object.create(null);
    Object.assign(view, entries);

    return InputViewFreezer.freeze(view);
}

describe("SchemaGuidedCoercer — schema-guided form-body coercion", () => {
    describe("leaf coercion (delegated to InputValueCoercer)", () => {
        test("a numeric wire string under a number field becomes a number", () => {
            const schema = v.schema({ age: v.number().integer() });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ age: "30" }), schema);

            expect(coerced.age).toBe(30);
        });

        test("boolean wire tokens under a boolean field become booleans — including the HTML checkbox default \"on\"", () => {
            const schema = v.schema({
                subscribed: v.boolean(),
                verified: v.boolean(),
            });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ subscribed: "on", verified: "false" }),
                schema
            );

            expect(coerced.subscribed).toBe(true);
            expect(coerced.verified).toBe(false);
        });

        test("string fields are left as strings — no field type outside number / boolean is touched", () => {
            const schema = v.schema({ name: v.string(), joined: v.string() });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ name: "Ada", joined: "2026-01-01" }),
                schema
            );

            expect(coerced.name).toBe("Ada");
            expect(coerced.joined).toBe("2026-01-01");
        });

        test("optional / nullable modifiers do not change coercion — the field is still a NumberField underneath", () => {
            const schema = v.schema({ age: v.number().optional().nullable() });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ age: "42" }), schema);

            expect(coerced.age).toBe(42);
        });

        test("already-typed values pass through untouched — coercion only ever considers strings", () => {
            const schema = v.schema({ age: v.number(), subscribed: v.boolean() });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ age: 30, subscribed: true }),
                schema
            );

            expect(coerced.age).toBe(30);
            expect(coerced.subscribed).toBe(true);
        });

        test("null passes through untouched — a transform-produced null under a number field is not coerced", () => {
            // `ConvertEmptyStringsToNull` runs before the walk, so an empty
            // form field arrives here as `null`. The walker must hand it to
            // the validator as-is (where `.nullable()` decides its fate),
            // never invent a value for it.
            const schema = v.schema({ age: v.number().nullable() });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ age: null }), schema);

            expect(coerced.age).toBeNull();
        });
    });

    describe("non-fixing contract — invalid strings pass through for the validator's real error", () => {
        test("an unparseable number string stays a string", () => {
            const schema = v.schema({ age: v.number() });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ age: "abc" }), schema);

            expect(coerced.age).toBe("abc");
        });

        test("an unrecognised boolean token stays a string", () => {
            const schema = v.schema({ subscribed: v.boolean() });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ subscribed: "maybe" }), schema);

            expect(coerced.subscribed).toBe("maybe");
        });

        test("a whitespace-only string under a number field stays a string — the Number(\"\") === 0 footgun never silently repairs", () => {
            const schema = v.schema({ age: v.number() });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ age: "   " }), schema);

            expect(coerced.age).toBe("   ");
        });
    });

    describe("nested structures — recursion follows the schema", () => {
        test("a nested schema coerces its own number / boolean leaves", () => {
            const schema = v.schema({
                event: v.schema({
                    title: v.string(),
                    capacity: v.number(),
                    online: v.boolean(),
                }),
            });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ event: frozenView({ title: "Standup", capacity: "100", online: "true" }) }),
                schema
            );

            expect(coerced.event).toEqual({ title: "Standup", capacity: 100, online: true });
        });

        test("an array of numbers coerces every item", () => {
            const schema = v.schema({ scores: v.array(v.number()) });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ scores: ["1", "2", "3"] }),
                schema
            );

            expect(coerced.scores).toEqual([1, 2, 3]);
        });

        test("an array of objects coerces the number leaves inside each item", () => {
            const schema = v.schema({
                attendees: v.array({ email: v.string(), age: v.number() }),
            });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({
                    attendees: [
                        frozenView({ email: "a@example.com", age: "30" }),
                        frozenView({ email: "b@example.com", age: "41" }),
                    ],
                }),
                schema
            );

            expect(coerced.attendees).toEqual([
                { email: "a@example.com", age: 30 },
                { email: "b@example.com", age: 41 },
            ]);
        });

        test("deep nesting — object → array → object → number leaf coerces at full depth", () => {
            const schema = v.schema({
                event: v.schema({
                    sessions: v.array({ seat: v.schema({ row: v.number() }) }),
                }),
            });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({
                    event: frozenView({
                        sessions: [frozenView({ seat: frozenView({ row: "7" }) })],
                    }),
                }),
                schema
            );

            expect(coerced).toEqual({ event: { sessions: [{ seat: { row: 7 } }] } });
        });
    });

    describe("schema mismatches and undeclared keys — copied through unchanged", () => {
        test("keys the schema does not declare pass through as-is", () => {
            const schema = v.schema({ title: v.string() });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ title: "Standup", metadata: frozenView({ note: "keep", count: "5" }) }),
                schema
            );

            // `count` sits under an undeclared key, so no schema guides it —
            // it must NOT be coerced.
            expect(coerced.metadata).toEqual({ note: "keep", count: "5" });
        });

        test("a string where the schema wants a nested object passes through for the validator's real error", () => {
            const schema = v.schema({ event: v.schema({ title: v.string() }) });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ event: "not-an-object" }), schema);

            expect(coerced.event).toBe("not-an-object");
        });

        test("an object where the schema wants a number is copied, never coerced", () => {
            const schema = v.schema({ age: v.number() });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ age: frozenView({ sneaky: "30" }) }),
                schema
            );

            expect(coerced.age).toEqual({ sneaky: "30" });
        });

        test("a scalar where the schema wants an array passes through unchanged", () => {
            // `tags=a` (no brackets) expands to a plain string; the schema's
            // array field must receive it as-is and reject it itself.
            const schema = v.schema({ tags: v.array(v.string()) });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ tags: "a" }), schema);

            expect(coerced.tags).toBe("a");
        });
    });

    describe("opaque leaves — carried by reference, never rebuilt", () => {
        test("a File part keeps its original reference, under a declared field and an undeclared key alike", () => {
            // The declared field is one the coercer converts strings for,
            // so the File passes that path untouched and is left for the
            // field to refuse.
            const avatar = new File(["avatar-bytes"], "avatar.png", { type: "image/png" });
            const extra = new File(["extra-bytes"], "extra.bin");
            const schema = v.schema({ avatar: v.boolean() });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ avatar: avatar, unrelated: extra }),
                schema
            );

            expect(coerced.avatar).toBe(avatar);
            expect(coerced.unrelated).toBe(extra);
        });

        test("a class instance (non-plain object) is carried by reference, not deep-copied", () => {
            const stamp = new Date("2026-01-01T00:00:00Z");
            const schema = v.schema({ title: v.string() });

            const coerced = SchemaGuidedCoercer.coerce(frozenView({ title: "x", stamp: stamp }), schema);

            expect(coerced.stamp).toBe(stamp);
        });
    });

    describe("freshness — the output is a fully mutable tree that never aliases the frozen input", () => {
        test("every container in the output is a new, mutable object — mutating it leaves the frozen view untouched", () => {
            const view = frozenView({
                event: frozenView({ title: "Standup", capacity: "100" }),
                tags: ["a", "b"],
            });
            const schema = v.schema({
                event: v.schema({ title: v.string(), capacity: v.number() }),
                tags: v.array(v.string()),
            });

            const coerced = SchemaGuidedCoercer.coerce(view, schema);

            expect(coerced).not.toBe(view);
            expect(coerced.event).not.toBe(view.event);
            expect(coerced.tags).not.toBe(view.tags);

            // The whole point of the fresh tree: prepare() may reshape it in
            // place at any depth.
            (coerced.event as Record<string, unknown>).title = "Renamed";
            (coerced.tags as unknown[]).push("c");

            expect((view.event as Record<string, unknown>).title).toBe("Standup");
            expect(view.tags).toEqual(["a", "b"]);
        });

        test("undeclared subtrees are deep-copied too — no frozen pocket survives inside the snapshot", () => {
            const view = frozenView({ metadata: frozenView({ nested: frozenView({ note: "x" }) }) });
            const schema = v.schema({ title: v.string().optional() });

            const coerced = SchemaGuidedCoercer.coerce(view, schema);
            const nested = (coerced.metadata as Record<string, unknown>).nested as Record<string, unknown>;

            expect(Object.isFrozen(nested)).toBe(false);
            nested.note = "rewritten";

            expect(((view.metadata as Record<string, unknown>).nested as Record<string, unknown>).note).toBe("x");
        });
    });

    describe("prototype safety", () => {
        test("a form field named __proto__ lands as inert own data and Object.prototype is untouched", () => {
            // Build the view the way the expander would: an own `__proto__`
            // data key on a null-prototype record (assignment on a null-proto
            // object cannot hit a prototype setter).
            const view: Record<string, unknown> = Object.create(null);
            view["__proto__"] = { polluted: "yes" };
            const schema = v.schema({ title: v.string().optional() });

            const coerced = SchemaGuidedCoercer.coerce(InputViewFreezer.freeze(view), schema);

            expect(Object.hasOwn(coerced, "__proto__")).toBe(true);
            expect(coerced["__proto__"]).toEqual({ polluted: "yes" });
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.getPrototypeOf(coerced)).toBeNull();
        });

        test("a data key colliding with an Object.prototype member is never mistaken for a schema field", () => {
            // `shape["toString"]` on a plain shape object would fall through
            // to `Object.prototype.toString` without the own-key guard — the
            // walker must treat the key as undeclared and copy it through.
            const schema = v.schema({ title: v.string().optional() });

            const coerced = SchemaGuidedCoercer.coerce(
                frozenView({ toString: "not-a-validator", constructor: "also-data" }),
                schema
            );

            expect(coerced["toString"]).toBe("not-a-validator");
            expect(coerced["constructor"]).toBe("also-data");
        });
    });
});
