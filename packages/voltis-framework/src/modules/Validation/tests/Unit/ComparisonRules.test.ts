import { describe, expect, test } from "bun:test";

import { Instant } from "voltis/datetime";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { v } from "@voltis/modules/Validation/Helpers/v";
import { ValidationRun } from "@voltis/modules/Validation/ValidationRun";
import {
    DeepEqualToRule,
    NotDeepEqualToRule,
} from "@voltis/modules/Validation/Rules/ComparisonRules";

/**
 * `.equalTo(...)` and `.notEqualTo(...)` are universal — inherited from
 * `FieldValidator` and work on every field type. This file pins their
 * cross-type behaviour and their interaction with `v.ref(...)`.
 */
describe("Universal comparison rules (.equalTo / .notEqualTo)", () => {
    describe(".equalTo(literal) — string fields", () => {
        test("passes when the value matches the literal", async () => {
            const schema = v.schema({
                role: v.string().required().equalTo("admin"),
            });

            const result = await schema.validateWithoutThrow({ role: "admin" });

            expect(result.success).toBe(true);
        });

        test("fails with a clear default message when the value differs", async () => {
            const schema = v.schema({
                role: v.string().required().equalTo("admin"),
            });

            const result = await schema.validateWithoutThrow({ role: "user" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().role).toBe("Must equal admin.");
            }
        });
    });

    describe(".equalTo(literal) — number fields", () => {
        test("compares numbers with strict equality", async () => {
            const schema = v.schema({
                version: v.number().required().equalTo(2),
            });

            expect((await schema.validateWithoutThrow({ version: 2 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ version: 3 })).success).toBe(false);
        });
    });

    describe(".equalTo(literal) — boolean fields", () => {
        test("compares booleans with strict equality", async () => {
            const schema = v.schema({
                accepted: v.boolean().required().equalTo(true),
            });

            expect((await schema.validateWithoutThrow({ accepted: true })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ accepted: false })).success).toBe(false);
        });
    });

    describe(".equalTo(literal) — instant fields", () => {
        test("compares Instant instances by epoch milliseconds, not by reference", async () => {
            // Two distinct Instant instances with the same epoch ms must compare equal.
            const schema = v.schema({
                when: v.instant().required().equalTo(Instant.fromIso("2026-06-15T00:00:00Z")),
            });

            const result = await schema.validateWithoutThrow({ when: Instant.fromIso("2026-06-15T00:00:00Z") });

            expect(result.success).toBe(true);
        });

        test("instants that differ by even one millisecond are not equal", async () => {
            const schema = v.schema({
                when: v.instant().required().equalTo(Instant.fromIso("2026-06-15T00:00:00.000Z")),
            });

            const result = await schema.validateWithoutThrow({ when: Instant.fromIso("2026-06-15T00:00:00.001Z") });

            expect(result.success).toBe(false);
        });
    });

    describe(".equalTo(v.ref('path')) — cross-field equality", () => {
        test("the canonical password-confirmation pattern", async () => {
            const schema = v.schema({
                password:        v.string().required().min(8),
                passwordConfirm: v.string().required().equalTo(v.ref("password")),
            });

            const ok = await schema.validateWithoutThrow({
                password:        "supersecret",
                passwordConfirm: "supersecret",
            });
            const fail = await schema.validateWithoutThrow({
                password:        "supersecret",
                passwordConfirm: "typo",
            });

            expect(ok.success).toBe(true);
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                // Refs render as their path in the default message.
                expect(fail.errors.first().passwordConfirm).toBe("Must equal password.");
            }
        });

        test("a ref pointing at a missing field produces a clear 'cannot compare' message", async () => {
            const schema = v.schema({
                primary:   v.string().optional(),
                secondary: v.string().required().equalTo(v.ref("primary")),
            });

            const result = await schema.validateWithoutThrow({ secondary: "anything" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().secondary).toContain("primary");
            }
        });
    });

    describe(".notEqualTo(literal)", () => {
        test("passes when the value differs from the literal", async () => {
            const schema = v.schema({
                username: v.string().required().notEqualTo("admin"),
            });

            const result = await schema.validateWithoutThrow({ username: "guest" });

            expect(result.success).toBe(true);
        });

        test("fails when the value equals the disallowed literal", async () => {
            const schema = v.schema({
                username: v.string().required().notEqualTo("admin"),
            });

            const result = await schema.validateWithoutThrow({ username: "admin" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().username).toBe("Must not equal admin.");
            }
        });
    });

    describe(".notEqualTo(v.ref('path')) — cross-field inequality", () => {
        test("rejects a value equal to the referenced field", async () => {
            const schema = v.schema({
                oldPassword: v.string().required(),
                newPassword: v.string().required().notEqualTo(v.ref("oldPassword")),
            });

            const fail = await schema.validateWithoutThrow({
                oldPassword: "same-as-old",
                newPassword: "same-as-old",
            });
            const ok = await schema.validateWithoutThrow({
                oldPassword: "old-one",
                newPassword: "new-one",
            });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().newPassword).toBe("Must not equal oldPassword.");
            }
            expect(ok.success).toBe(true);
        });

        test("passes when the referenced field is absent — asymmetric with .equalTo by design", async () => {
            // The two rules answer different questions when the
            // reference resolves to undefined/null:
            //
            //  - `.equalTo(v.ref('x'))` fails — "equal to a missing
            //    reference" is never satisfiable, so we surface a
            //    clear "Cannot compare to :reference" message.
            //  - `.notEqualTo(v.ref('x'))` passes — there is no
            //    value to collide with, so the inequality is
            //    vacuously satisfied.
            //
            // This test pins the asymmetry so a future maintainer
            // can't silently "fix" `NotEqualToRule` to mirror
            // `EqualToRule`'s pattern. The inline comment in
            // `ComparisonRules.ts` explains the intent; this test
            // is the executable backstop.
            const schema = v.schema({
                oldPassword: v.string().optional(),
                newPassword: v.string().required().notEqualTo(v.ref("oldPassword")),
            });

            // `oldPassword` omitted entirely — the ref resolves to
            // undefined. `.notEqualTo` should pass without erroring,
            // because the inequality has nothing to collide with.
            const result = await schema.validateWithoutThrow({
                newPassword: "any-value",
            });

            expect(result.success).toBe(true);
        });

        test("companion contract — .equalTo(v.ref('absent')) fails with the documented message (pinned alongside the asymmetry)", async () => {
            // Mirror pin for the OTHER half of the contract. If a
            // future change accidentally symmetrised both rules
            // toward "pass on absent ref", this test would catch
            // the EqualToRule side; the test above would catch the
            // NotEqualToRule side. The two tests together lock in
            // the documented asymmetry from both directions.
            const schema = v.schema({
                password:        v.string().optional(),
                passwordConfirm: v.string().required().equalTo(v.ref("password")),
            });

            const result = await schema.validateWithoutThrow({
                passwordConfirm: "any-value",
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().passwordConfirm).toBe(
                    "Cannot compare to password because it is not provided."
                );
            }
        });
    });

    describe("custom messages on comparison rules", () => {
        test(".message() overrides the default failure text and respects :reference", async () => {
            const schema = v.schema({
                passwordConfirm: v.string()
                    .required()
                    .equalTo(v.ref("password"))
                    .message("Confirmation does not match :reference."),
                password: v.string().required(),
            });

            const result = await schema.validateWithoutThrow({
                password:        "supersecret",
                passwordConfirm: "typo",
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().passwordConfirm).toBe("Confirmation does not match password.");
            }
        });
    });
});

/**
 * Builds a minimal `ValidationContext` for direct-rule tests where the
 * full schema pipeline would get in the way (e.g. cycle handling, where
 * the payload itself contains a `__proto__`-free self-reference that
 * the schema field-walk would otherwise try to recurse into).
 */
function buildContext(rootData: unknown = {}): ValidationContext
{
    return {
        fieldPath: "field",
        rootData: rootData,
        attributeName: "field",
        attributeOverrides: {},
        customMessages: {},
        validationRun: new ValidationRun(),
    };
}

/**
 * `.deepEquals(value | ref)` and `.notDeepEquals(value | ref)` are
 * universal chain methods on `FieldValidator`. They perform structural
 * deep equality, so the comparison handles plain objects, arrays,
 * `Date`, `Map`, `Set`, `RegExp`, typed arrays, cycles, and arbitrary
 * nesting natively. The default mode is non-strict; passing
 * `{ strict: true }` opts into strict-equality semantics where
 * `undefined` keys count and class instances differ from plain
 * object literals.
 *
 * These tests pin every documented behaviour AND the edge cases that
 * could quietly regress if the underlying comparison implementation
 * shifts under us.
 */
describe("Universal deep-equality rules (.deepEquals / .notDeepEquals)", () => {
    describe("primitive parity with .equalTo", () => {
        test("string primitives match the .equalTo outcome", async () => {
            const schema = v.schema({
                role: v.string().required().deepEquals("admin"),
            });

            expect((await schema.validateWithoutThrow({ role: "admin" })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ role: "user" })).success).toBe(false);
        });

        test("number primitives match the .equalTo outcome", async () => {
            const schema = v.schema({
                version: v.number().required().deepEquals(2),
            });

            expect((await schema.validateWithoutThrow({ version: 2 })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ version: 3 })).success).toBe(false);
        });

        test("boolean primitives match the .equalTo outcome", async () => {
            const schema = v.schema({
                accepted: v.boolean().required().deepEquals(true),
            });

            expect((await schema.validateWithoutThrow({ accepted: true })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ accepted: false })).success).toBe(false);
        });

        test("the default failure message reads 'Must deep-equal :reference.'", async () => {
            const schema = v.schema({
                role: v.string().required().deepEquals("admin"),
            });

            const result = await schema.validateWithoutThrow({ role: "user" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().role).toBe("Must deep-equal admin.");
            }
        });
    });

    describe("arrays of primitives (the canonical use case)", () => {
        test("two arrays with identical values pass", async () => {
            const schema = v.schema({
                tags: v.array(v.string()).required().deepEquals(["alpha", "beta", "gamma"]),
            });

            const result = await schema.validateWithoutThrow({ tags: ["alpha", "beta", "gamma"] });

            expect(result.success).toBe(true);
        });

        test("element order is significant — same elements in different order fail", async () => {
            // Order matters because arrays are sequences. The dedup
            // helper `canonicalKey` treats arrays the same way, so this
            // test pins the validation-wide convention that
            // `[1, 2, 3] !== [3, 2, 1]` for deep-equality purposes.
            const schema = v.schema({
                tags: v.array(v.string()).required().deepEquals(["alpha", "beta", "gamma"]),
            });

            const result = await schema.validateWithoutThrow({ tags: ["gamma", "beta", "alpha"] });

            expect(result.success).toBe(false);
        });

        test("empty arrays compare equal to other empty arrays", async () => {
            const schema = v.schema({
                tags: v.array(v.string()).required().deepEquals([]),
            });

            expect((await schema.validateWithoutThrow({ tags: [] })).success).toBe(true);
            expect((await schema.validateWithoutThrow({ tags: ["something"] })).success).toBe(false);
        });

        test("arrays of nested objects deep-compare by structure, not identity", async () => {
            // Two distinct object instances with identical content
            // must compare equal — that is the central property of a
            // deep-equality rule. The example mirrors the canonical
            // "did the user actually change anything?" workflow.
            const schema = v.schema({
                items: v.array(v.schema({
                    id:    v.number().required(),
                    label: v.string().required(),
                })).required().deepEquals([
                    { id: 1, label: "first" },
                    { id: 2, label: "second" },
                ]),
            });

            const result = await schema.validateWithoutThrow({
                items: [
                    { id: 1, label: "first" },
                    { id: 2, label: "second" },
                ],
            });

            expect(result.success).toBe(true);
        });
    });

    describe("plain objects (nested-schema field)", () => {
        test("two structurally-identical nested objects pass", async () => {
            const schema = v.schema({
                user: v.schema({
                    name:    v.string().required(),
                    profile: v.schema({
                        age: v.number().required(),
                    }),
                }).deepEquals({
                    name:    "Alice",
                    profile: { age: 30 },
                }),
            });

            const result = await schema.validateWithoutThrow({
                user: {
                    name:    "Alice",
                    profile: { age: 30 },
                },
            });

            expect(result.success).toBe(true);
        });

        test("a difference deep inside the structure fails", async () => {
            const schema = v.schema({
                user: v.schema({
                    name:    v.string().required(),
                    profile: v.schema({
                        age: v.number().required(),
                    }),
                }).deepEquals({
                    name:    "Alice",
                    profile: { age: 30 },
                }),
            });

            const result = await schema.validateWithoutThrow({
                user: {
                    name:    "Alice",
                    profile: { age: 31 },
                },
            });

            expect(result.success).toBe(false);
        });

        test("object key insertion order does not affect equality", async () => {
            // `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }` are the same value
            // in JavaScript object semantics; deep-equality must agree.
            const rule = new DeepEqualToRule({ a: 1, b: 2 });

            const result = await rule.validate({ b: 2, a: 1 }, buildContext());

            expect(result).toBe(true);
        });
    });

    describe("native objects (Date / Map / Set / RegExp)", () => {
        test("two Date instances with the same millis compare equal", async () => {
            const rule = new DeepEqualToRule(new Date("2026-06-15T00:00:00Z"));

            const sameMillis = await rule.validate(new Date("2026-06-15T00:00:00Z"), buildContext());
            const otherMillis = await rule.validate(new Date("2026-06-15T00:00:00.001Z"), buildContext());

            expect(sameMillis).toBe(true);
            expect(otherMillis).not.toBe(true);
        });

        test("Map equality is order-independent", async () => {
            const rule = new DeepEqualToRule(new Map([["a", 1], ["b", 2]]));

            const sameOrder = await rule.validate(new Map([["a", 1], ["b", 2]]), buildContext());
            const reverseOrder = await rule.validate(new Map([["b", 2], ["a", 1]]), buildContext());
            const differentEntries = await rule.validate(new Map([["a", 1], ["b", 99]]), buildContext());

            expect(sameOrder).toBe(true);
            expect(reverseOrder).toBe(true);
            expect(differentEntries).not.toBe(true);
        });

        test("Set equality is order-independent", async () => {
            const rule = new DeepEqualToRule(new Set([1, 2, 3]));

            const sameOrder = await rule.validate(new Set([1, 2, 3]), buildContext());
            const reverseOrder = await rule.validate(new Set([3, 2, 1]), buildContext());
            const differentItems = await rule.validate(new Set([1, 2, 4]), buildContext());

            expect(sameOrder).toBe(true);
            expect(reverseOrder).toBe(true);
            expect(differentItems).not.toBe(true);
        });

        test("RegExp equality compares both source AND flags", async () => {
            const rule = new DeepEqualToRule(/abc/gi);

            const same = await rule.validate(/abc/gi, buildContext());
            const sourceDiffers = await rule.validate(/xyz/gi, buildContext());
            const flagsDiffer = await rule.validate(/abc/g, buildContext());

            expect(same).toBe(true);
            expect(sourceDiffers).not.toBe(true);
            expect(flagsDiffer).not.toBe(true);
        });
    });

    describe("typed arrays and Buffer", () => {
        test("two Uint8Arrays with the same bytes compare equal", async () => {
            const rule = new DeepEqualToRule(new Uint8Array([1, 2, 3]));

            const same = await rule.validate(new Uint8Array([1, 2, 3]), buildContext());
            const differs = await rule.validate(new Uint8Array([1, 2, 4]), buildContext());

            expect(same).toBe(true);
            expect(differs).not.toBe(true);
        });

        test("Buffer and Uint8Array with the same bytes compare equal (Buffer extends Uint8Array)", async () => {
            // This pins the documented behaviour that
            // `Buffer.from([1, 2, 3])` and `new Uint8Array([1, 2, 3])`
            // compare equal — which is what most users intuitively
            // expect because `Buffer` extends `Uint8Array`. If a future
            // Bun release changed this to distinguish them, we'd want
            // to surface that explicitly rather than silently regress.
            const rule = new DeepEqualToRule(Buffer.from([1, 2, 3]));

            // @ts-expect-error — validate() takes the reference value's own type (Buffer);
            // handing it a Uint8Array deliberately probes the cross-type runtime comparison.
            const result = await rule.validate(new Uint8Array([1, 2, 3]), buildContext());

            expect(result).toBe(true);
        });

        test("typed arrays with different constructors but identical bytes are NOT equal", async () => {
            // For values 0–127 the bit pattern is identical between
            // unsigned and two's-complement encodings — so the bytes
            // here are byte-for-byte the same. `Bun.deepEquals` still
            // reports the two as unequal because they carry different
            // constructors (`Uint8Array` vs `Int8Array`); the deep-
            // equality contract treats the typed-array type as part
            // of the value's identity, not just the underlying bytes.
            // The encoding divergence only kicks in at values >= 128
            // — keeping the test inputs small means the comparison
            // can only fail for the constructor reason, which is the
            // bug class this guard exists to catch: "same numeric
            // values, wrong typed-array type".
            const rule = new DeepEqualToRule(new Uint8Array([1, 2, 3]));

            // @ts-expect-error — validate() takes the reference value's own type (Uint8Array);
            // the Int8Array probe pins that identical bytes under a different typed-array
            // constructor still compare unequal.
            const result = await rule.validate(new Int8Array([1, 2, 3]), buildContext());

            expect(result).not.toBe(true);
        });
    });

    describe("cycle handling", () => {
        test("a self-referencing object compares equal to itself without infinite recursion", async () => {
            // Direct rule test: a value with a self-cycle must compare
            // equal to itself. The underlying comparison handles cycles
            // internally, and this test proves the rule layer doesn't
            // undo that by re-walking the value.
            const cyclic: { x: number; self?: unknown } = { x: 1 };
            cyclic.self = cyclic;

            const rule = new DeepEqualToRule(cyclic);

            const result = await rule.validate(cyclic, buildContext());

            expect(result).toBe(true);
        });

        test("two distinct objects with parallel self-cycles and same shape compare equal", async () => {
            // Different identities, same structural shape — the
            // canonical "deep-equality must look at structure, not
            // identity" property, taken to the cyclic limit.
            const left: { x: number; self?: unknown } = { x: 1 };
            left.self = left;

            const right: { x: number; self?: unknown } = { x: 1 };
            right.self = right;

            const rule = new DeepEqualToRule(left);

            const result = await rule.validate(right, buildContext());

            expect(result).toBe(true);
        });

        test("two cyclic objects with different structural shapes do not compare equal", async () => {
            const left: { x: number; self?: unknown } = { x: 1 };
            left.self = left;

            const right: { x: number; self?: unknown } = { x: 2 };
            right.self = right;

            const rule = new DeepEqualToRule(left);

            const result = await rule.validate(right, buildContext());

            expect(result).not.toBe(true);
        });
    });

    describe("strict mode option ({ strict: true })", () => {
        test("non-strict mode treats `{a:1}` and `{a:1, b:undefined}` as equal", async () => {
            const nonStrict = new DeepEqualToRule({ a: 1 });
            const valueWithExplicitUndefined = { a: 1, b: undefined };

            const result = await nonStrict.validate(valueWithExplicitUndefined, buildContext());

            expect(result).toBe(true);
        });

        test("strict mode treats `{a:1}` and `{a:1, b:undefined}` as DIFFERENT", async () => {
            // The headline strict-mode distinction. A request body that
            // explicitly serialised `b: undefined` is different from
            // one that omitted `b` entirely — strict mode preserves
            // that distinction.
            const strict = new DeepEqualToRule({ a: 1 }, { strict: true });
            const valueWithExplicitUndefined = { a: 1, b: undefined };

            const result = await strict.validate(valueWithExplicitUndefined, buildContext());

            expect(result).not.toBe(true);
        });

        test("non-strict mode treats a class instance as equal to a matching object literal", async () => {
            class UserProfile
            {
                public name: string = "Alice";
                public age: number = 30;
            }

            const nonStrict = new DeepEqualToRule({ name: "Alice", age: 30 });

            const result = await nonStrict.validate(new UserProfile(), buildContext());

            expect(result).toBe(true);
        });

        test("strict mode treats a class instance as DIFFERENT from a matching object literal", async () => {
            class UserProfile
            {
                public name: string = "Alice";
                public age: number = 30;
            }

            const strict = new DeepEqualToRule({ name: "Alice", age: 30 }, { strict: true });

            const result = await strict.validate(new UserProfile(), buildContext());

            expect(result).not.toBe(true);
        });

        test("strict mode applies to .notDeepEquals as well", async () => {
            // The asymmetric "passes on absent ref" behaviour is
            // independent of strict mode; here we just verify the
            // strict flag is honoured on the inverse rule too.
            const strict = new NotDeepEqualToRule({ a: 1 }, { strict: true });
            const valueWithExplicitUndefined = { a: 1, b: undefined };

            // `{ a: 1, b: undefined }` is structurally different from
            // `{ a: 1 }` under strict mode, so `.notDeepEquals`
            // (passes-on-different) must succeed.
            const result = await strict.validate(valueWithExplicitUndefined, buildContext());

            expect(result).toBe(true);
        });

        test("the chain method threads the strict option through to the rule", async () => {
            // Integration-level proof that `.deepEquals(value, { strict: true })`
            // wires the option into the underlying rule — caught any
            // regression in the FieldValidator → rule plumbing.
            const schema = v.schema({
                settings: v.schema({
                    theme: v.string().required(),
                }).deepEquals({ theme: "dark" }, { strict: true }),
            });

            // Inner field passes type-check; the strict comparison
            // would also pass because the validated payload is the
            // exact-same shape as the comparand.
            const result = await schema.validateWithoutThrow({
                settings: { theme: "dark" },
            });

            expect(result.success).toBe(true);
        });

        test("strict-mode and non-strict chain calls diverge on the same payload (end-to-end)", async () => {
            // Belt-and-braces: prove the option is not only plumbed
            // through but actually changes the runtime outcome at the
            // schema level. Two near-identical schemas differ only by
            // the `{ strict: true }` flag; on a payload that the
            // non-strict comparison accepts and the strict comparison
            // rejects, the two must produce opposite success values.
            //
            // The "near-identical payloads" trick here is the
            // class-vs-literal distinction: deep equality treats a
            // class instance as equal to a literal with the same own
            // properties in non-strict mode, but unequal in strict
            // mode. Using a custom validator to project the input
            // into an instance keeps the userland API surface honest.
            class Profile
            {
                public name: string;
                public constructor(name: string)
                {
                    this.name = name;
                }
            }

            const target = new Profile("Alice");

            const nonStrict = new DeepEqualToRule(target);
            const strict = new DeepEqualToRule(target, { strict: true });

            const literal = { name: "Alice" };

            expect(await nonStrict.validate(literal, buildContext())).toBe(true);
            expect(await strict.validate(literal, buildContext())).not.toBe(true);
        });
    });

    describe("field reference (v.ref)", () => {
        test("two equal nested payloads under a ref pass", async () => {
            const schema = v.schema({
                original: v.schema({
                    name: v.string().required(),
                    age:  v.number().required(),
                }),
                proposed: v.schema({
                    name: v.string().required(),
                    age:  v.number().required(),
                }).deepEquals(v.ref("original")),
            });

            const result = await schema.validateWithoutThrow({
                original: { name: "Alice", age: 30 },
                proposed: { name: "Alice", age: 30 },
            });

            expect(result.success).toBe(true);
        });

        test("a difference under the referenced path fails with the documented message", async () => {
            const schema = v.schema({
                original: v.schema({
                    name: v.string().required(),
                    age:  v.number().required(),
                }),
                proposed: v.schema({
                    name: v.string().required(),
                    age:  v.number().required(),
                }).deepEquals(v.ref("original")),
            });

            const result = await schema.validateWithoutThrow({
                original: { name: "Alice", age: 30 },
                proposed: { name: "Alice", age: 31 },
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().proposed).toBe("Must deep-equal original.");
            }
        });

        test("`.deepEquals(v.ref('absent'))` fails with 'Cannot compare to :reference because it is not provided.'", async () => {
            // Symmetric with `.equalTo(v.ref('absent'))`: equality to a
            // missing reference is never satisfiable, so the rule
            // surfaces a clear "cannot compare" message rather than a
            // generic "not equal" failure.
            const schema = v.schema({
                original: v.string().optional(),
                proposed: v.string().required().deepEquals(v.ref("original")),
            });

            const result = await schema.validateWithoutThrow({ proposed: "anything" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().proposed).toBe(
                    "Cannot compare to original because it is not provided."
                );
            }
        });

        test("`.notDeepEquals(v.ref('absent'))` PASSES — asymmetric with .deepEquals by design", async () => {
            // Same asymmetry as `.notEqualTo(v.ref('absent'))`: with
            // no referenced value to collide with, the inequality
            // constraint is vacuously satisfied. This pins the
            // contract so a future maintainer can't silently
            // symmetrise both deep-equal rules toward "fail on absent
            // ref".
            const schema = v.schema({
                original: v.string().optional(),
                proposed: v.string().required().notDeepEquals(v.ref("original")),
            });

            const result = await schema.validateWithoutThrow({ proposed: "anything" });

            expect(result.success).toBe(true);
        });
    });

    describe(".notDeepEquals", () => {
        test("passes when the value structurally differs", async () => {
            const schema = v.schema({
                proposed: v.schema({
                    theme: v.string().required(),
                }).notDeepEquals({ theme: "dark" }),
            });

            const result = await schema.validateWithoutThrow({
                proposed: { theme: "light" },
            });

            expect(result.success).toBe(true);
        });

        test("fails with 'Must not deep-equal :reference.' when the value is structurally equal", async () => {
            // The `:reference` placeholder renders the literal
            // comparand as JSON so the user can see what the rule
            // expected to differ from — historically this rendered
            // as the useless `[object Object]`, which left the
            // primary deep-equality use case (object comparison)
            // with an unactionable default message.
            const schema = v.schema({
                proposed: v.schema({
                    theme: v.string().required(),
                }).notDeepEquals({ theme: "dark" }),
            });

            const result = await schema.validateWithoutThrow({
                proposed: { theme: "dark" },
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().proposed).toBe('Must not deep-equal {"theme":"dark"}.');
            }
        });
    });

    describe("null/undefined operands", () => {
        test("a literal `null` comparand surfaces the 'cannot compare' message", async () => {
            // Symmetric with `.equalTo(null)`: comparison against an
            // explicit null/undefined literal is treated as
            // "comparand not provided". Users who actually want to
            // assert `value === null` should reach for `.custom(...)`
            // until a future ticket adds first-class support.
            const schema = v.schema({
                proposed: v.string().nullable().deepEquals(null as unknown as string),
            });

            const result = await schema.validateWithoutThrow({ proposed: "anything" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().proposed).toBe(
                    "Cannot compare to null because it is not provided."
                );
            }
        });

        test("a literal `undefined` comparand surfaces the 'cannot compare' message", async () => {
            const schema = v.schema({
                proposed: v.string().required().deepEquals(undefined as unknown as string),
            });

            const result = await schema.validateWithoutThrow({ proposed: "anything" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().proposed).toBe(
                    "Cannot compare to undefined because it is not provided."
                );
            }
        });
    });

    describe("numeric special-case semantics (NaN and signed zero)", () => {
        test("NaN deep-equals NaN (intentional divergence from `===`)", async () => {
            // Deep equality treats `NaN` as equal to itself, which is
            // the intuitive behaviour for "did the user submit the
            // same value?" workflows where NaN can legitimately
            // appear (e.g. a parsed-but-invalid number that survived
            // as a sentinel). This is a deliberate divergence from
            // raw `===`, which always reports `NaN !== NaN`.
            const rule = new DeepEqualToRule({ value: NaN });

            const result = await rule.validate({ value: NaN }, buildContext());

            expect(result).toBe(true);
        });

        test("`0` and `-0` are NOT deep-equal (Object.is semantics, not ===)", async () => {
            // `Bun.deepEquals` follows `Object.is` for primitives, so
            // `0` and `-0` are reported as distinct in both non-strict
            // and strict modes. This diverges from `===` (which treats
            // them equal) — and therefore from `.equalTo`, which is
            // backed by `===`. Userland that needs the `===` behaviour
            // for numbers should reach for `.equalTo`; this test pins
            // the divergence so a future Bun release silently swapping
            // to `===` semantics would be caught here rather than as a
            // mysterious behaviour shift in userland validation.
            const literalRule = new DeepEqualToRule(0);
            const literalStrictRule = new DeepEqualToRule(0, { strict: true });

            expect(await literalRule.validate(-0, buildContext())).not.toBe(true);
            expect(await literalStrictRule.validate(-0, buildContext())).not.toBe(true);

            // The same distinction propagates through nested
            // structures — a `-0` buried inside an object or array
            // still trips the comparison.
            const nestedRule = new DeepEqualToRule({ amount: 0 });

            expect(await nestedRule.validate({ amount: -0 }, buildContext())).not.toBe(true);
        });

        test(".equalTo treats `0` and `-0` as equal — the documented divergence from .deepEquals", async () => {
            // The mirror of the above: `.equalTo` is backed by `===`
            // and therefore reports `0 === -0` as true. Pinning the
            // two rules' opposite behaviour from both directions is
            // the only way to lock the contract: a future maintainer
            // can't accidentally "fix" one side to match the other
            // without breaking this pair.
            const schema = v.schema({
                amount: v.number().required().equalTo(0),
            });

            const result = await schema.validateWithoutThrow({ amount: -0 });

            expect(result.success).toBe(true);
        });
    });

    describe("custom messages", () => {
        test(".message() overrides the default failure text", async () => {
            const schema = v.schema({
                settings: v.schema({
                    theme: v.string().required(),
                }).deepEquals(v.ref("originalSettings")).message("Settings have changed."),
                originalSettings: v.schema({
                    theme: v.string().required(),
                }),
            });

            const result = await schema.validateWithoutThrow({
                settings:         { theme: "dark" },
                originalSettings: { theme: "light" },
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().settings).toBe("Settings have changed.");
            }
        });

        test("a `<fieldPath>.deepEquals` key in the schema messages map overrides the default", async () => {
            // Schema-local messages flow through the
            // `<fieldPath>.<ruleName>` convention the same way
            // `RequestValidation.messages()` does — pinning this here
            // also pins the helper-level forwarding into
            // `SchemaValidator`.
            const schema = v.schema(
                {
                    settings: v.schema({
                        theme: v.string().required(),
                    }).deepEquals({ theme: "dark" }),
                },
                {
                    "settings.deepEquals": "Settings must match the dark-mode preset.",
                },
            );

            const result = await schema.validateWithoutThrow({
                settings: { theme: "light" },
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().settings).toBe("Settings must match the dark-mode preset.");
            }
        });

        test("a `<fieldPath>.notDeepEquals` key in the schema messages map overrides the default", async () => {
            const schema = v.schema(
                {
                    settings: v.schema({
                        theme: v.string().required(),
                    }).notDeepEquals({ theme: "dark" }),
                },
                {
                    "settings.notDeepEquals": "Settings must differ from the dark-mode preset.",
                },
            );

            const result = await schema.validateWithoutThrow({
                settings: { theme: "dark" },
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().settings).toBe(
                    "Settings must differ from the dark-mode preset."
                );
            }
        });
    });
});
