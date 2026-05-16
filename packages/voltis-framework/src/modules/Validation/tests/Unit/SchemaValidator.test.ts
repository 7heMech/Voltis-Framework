import { describe, expect, test } from "bun:test";

import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { v } from "@voltis/modules/Validation/Helpers/v";

describe("SchemaValidator", () => {
    describe("happy paths", () => {
        test("a schema with required and optional string fields validates a complete payload", async () => {
            const schema = v.schema({
                title:    v.string().required().min(2).max(255),
                location: v.string().optional().max(255),
            });

            const result = await schema.validateWithoutThrow({
                title: "Team standup",
                location: "Studio A",
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({
                    title: "Team standup",
                    location: "Studio A",
                });
            }
        });

        test("an absent optional field is omitted from the validated output (key, not value)", async () => {
            const schema = v.schema({
                title:    v.string().required(),
                location: v.string().optional(),
            });

            const result = await schema.validateWithoutThrow({ title: "Standup" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({ title: "Standup" });
                expect(Object.prototype.hasOwnProperty.call(result.data, "location")).toBe(false);
            }
        });

        test("a missing field with a `.default()` is filled in and emitted", async () => {
            const schema = v.schema({
                title:  v.string().required(),
                status: v.string().default("draft"),
            });

            const result = await schema.validateWithoutThrow({ title: "Standup" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({ title: "Standup", status: "draft" });
            }
        });

        test("a `.nullable()` field accepts an explicit null and writes it to the output", async () => {
            const schema = v.schema({
                title: v.string().required(),
                note:  v.string().nullable(),
            });

            const result = await schema.validateWithoutThrow({ title: "Standup", note: null });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({ title: "Standup", note: null });
            }
        });
    });

    describe("error paths", () => {
        test("a missing required field reports the default required message with the humanised attribute substituted in", async () => {
            const schema = v.schema({
                title: v.string().required(),
            });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.all()).toEqual({
                    title: ["The title field is required."],
                });
            }
        });

        test("a value that fails `.min(n)` reports the minimum-length default message with `:min` substituted", async () => {
            const schema = v.schema({
                title: v.string().required().min(5),
            });

            const result = await schema.validateWithoutThrow({ title: "hi" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()).toEqual({
                    title: "Must be at least 5 characters.",
                });
            }
        });

        test("a value with the wrong runtime type short-circuits at the type check", async () => {
            // Type errors stop the rule pipeline — `.min(5)` never runs because
            // the value is not a string in the first place.
            const schema = v.schema({
                title: v.string().required().min(5),
            });

            const result = await schema.validateWithoutThrow({ title: 42 });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.all()).toEqual({
                    title: ["The title field must be a string."],
                });
            }
        });

        test("a non-object payload is rejected with an empty-key error", async () => {
            const schema = v.schema({
                title: v.string().required(),
            });

            const result = await schema.validateWithoutThrow("not an object");

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("")).toBe(true);
            }
        });
    });

    describe("unknown-key stripping — mass-assignment & prototype-pollution safety contract", () => {
        // `SchemaValidator.executeValidation` iterates
        // `Object.keys(this.fields)` and writes ONLY those keys
        // into the validated output. Input keys that the schema
        // didn't declare are silently dropped — this is the right
        // behaviour and is the framework's mass-assignment
        // protection: a controller receiving a validated payload
        // can trust that no extra-and-unvalidated property leaks
        // through, regardless of what the HTTP client sent. The
        // contract was previously untested; these cases pin it so
        // a future refactor that switched to iterating input keys
        // would surface immediately as test failures rather than
        // as a silent security regression in production.

        test("extra input keys not declared in the schema are stripped from the validated output", async () => {
            // The mass-assignment contract the controller layer
            // relies on: a request body carrying an `isAdmin: true`
            // that the schema never asked for must NEVER reach the
            // controller through `validate(...)`.
            const schema = v.schema({ title: v.string().required() });

            const result = await schema.validateWithoutThrow({
                title:   "Hello",
                extra:   "unexpected",
                isAdmin: true,
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({ title: "Hello" });
                expect(Object.keys(result.data)).not.toContain("extra");
                expect(Object.keys(result.data)).not.toContain("isAdmin");
            }
        });

        test("the validated object has the same key set as the schema's declared fields (modulo optional/absent)", async () => {
            // Strengthens the previous test: the output's key set
            // must be EXACTLY the declared fields, not a superset.
            // If iteration ever drifted to "schema keys ∪ input
            // keys", this assertion would fail.
            const schema = v.schema({
                title:    v.string().required(),
                location: v.string().optional(),
            });

            const result = await schema.validateWithoutThrow({
                title:    "Hello",
                location: "Studio A",
                injected: "should not appear",
                rogue:    42,
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.keys(result.data).sort()).toEqual(["location", "title"]);
            }
        });

        test("an input `__proto__` key is not written to the output and does not pollute its prototype chain", async () => {
            // Defence-in-depth pin. SchemaValidator iterates
            // declared keys only, so an undeclared `__proto__`
            // input key is naturally skipped — but if iteration
            // ever changed to walk input keys (e.g. via `for...in`
            // or `Object.entries(input)`), an attacker-controlled
            // `__proto__` value could land on the validated
            // object's prototype chain. This test makes that
            // hypothetical regression a hard test failure.
            const schema = v.schema({ title: v.string().required() });

            const result = await schema.validateWithoutThrow({
                title:       "Hello",
                "__proto__": { evil: "should-not-reach-validator-output" },
            } as unknown as Record<string, unknown>);

            expect(result.success).toBe(true);
            if (result.success)
            {
                // No own `__proto__` key on the output dict.
                expect(Object.prototype.hasOwnProperty.call(result.data, "__proto__")).toBe(false);
                // The hypothetical pollution value MUST NOT be
                // reachable on the output via prototype lookup.
                expect((result.data as Record<string, unknown>)["evil"]).toBeUndefined();
                // A fresh, unrelated object MUST NOT have inherited
                // the pollution either — confirming the validator
                // didn't write to Object.prototype somewhere along
                // the way.
                expect(({} as Record<string, unknown>)["evil"]).toBeUndefined();
            }
        });

        test("an input `constructor` key is stripped and does not appear in the validated output", async () => {
            // Same defence-in-depth as `__proto__`, but for the
            // other commonly-abused inherited slot. `constructor`
            // is shadowable on plain objects (unlike `__proto__`
            // which has a setter), so a `for...in` iteration over
            // input would surface a user-provided `constructor`
            // value directly. The own-keys-only iteration over
            // `this.fields` prevents that.
            const schema = v.schema({ title: v.string().required() });

            const result = await schema.validateWithoutThrow({
                title:         "Hello",
                "constructor": "should-not-appear",
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.prototype.hasOwnProperty.call(result.data, "constructor")).toBe(false);
                // The genuine inherited Object constructor remains
                // accessible through the prototype chain — pin so
                // a future "always null-prototype the output"
                // refactor surfaces as a deliberate choice rather
                // than a silent breakage.
                expect((result.data as Record<string, unknown>).constructor).toBe(Object);
            }
        });

        test("input keys that overlap with built-in `Object.prototype` methods do not silently shadow them", async () => {
            // Symmetric case: a schema that declares a field named
            // `toString` will validate it normally — that's a
            // legitimate (if unusual) schema authorship choice. But
            // a payload carrying `toString` that the schema does
            // NOT declare must not affect the output. Pinned so the
            // "iterate declared keys only" contract holds for every
            // hazardous name, not just the two big ones above.
            const schema = v.schema({ title: v.string().required() });

            const result = await schema.validateWithoutThrow({
                title:      "Hello",
                "toString": "should-not-appear",
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(Object.prototype.hasOwnProperty.call(result.data, "toString")).toBe(false);
                // The inherited toString still works correctly.
                expect(typeof result.data.toString).toBe("function");
            }
        });
    });

    describe("`v.validate(...)` throwing entry point", () => {
        test("on success, returns the validated payload directly", async () => {
            const data = await v.validate({ title: "Standup" }, {
                title: v.string().required(),
            });

            expect(data).toEqual({ title: "Standup" });
        });

        test("on failure, throws `ValidationException` carrying the per-field errors", async () => {
            // The exception this throws is the same one the framework's
            // DefaultExceptionHandler renders as a 422 — proving the boundary
            // contract holds end to end.
            try
            {
                await v.validate({}, { title: v.string().required() });
                throw new Error("Expected ValidationException to be thrown.");
            }
            catch (caught: unknown)
            {
                expect(caught).toBeInstanceOf(ValidationException);
                expect((caught as ValidationException).errors).toEqual({
                    title: ["The title field is required."],
                });
            }
        });
    });

    describe("custom messages and attributes via `messages()` / `attributes()`", () => {
        test("a `<field>.<rule>` override replaces the default English message for that rule", async () => {
            const schema = v.schema({
                title: v.string().required().min(5),
            });

            const result = await schema.runWithMessages(
                { title: "hi" },
                { "title.min": "Title is too short — try something more descriptive." },
                {},
                null
            );

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()).toEqual({
                    title: "Title is too short — try something more descriptive.",
                });
            }
        });

        test("an `attributes()` override is substituted into the `:attribute` placeholder", async () => {
            const schema = v.schema({
                emailAddress: v.string().required(),
            });

            const result = await schema.runWithMessages(
                {},
                {},
                { emailAddress: "Email Address" },
                null
            );

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()).toEqual({
                    emailAddress: "The Email Address field is required.",
                });
            }
        });

        test("a wildcard `tags.*.min` override matches an indexed item path", async () => {
            const schema = v.schema({
                tags: v.array(v.string().required().min(3)).min(1),
            });

            const result = await schema.runWithMessages(
                { tags: ["ok", "x"] },
                { "tags.*.min": "Tags must be at least :min characters long." },
                {},
                null
            );

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()["tags.1"]).toBe("Tags must be at least 3 characters long.");
            }
        });
    });

    describe("`.bail()` (per-field, positional)", () => {
        test("rules pushed before `.bail()` collect normally, and the first failure after `.bail()` short-circuits", async () => {
            // Order: `required()` (passes — "x" is non-empty), `min(20)`
            // (fails — pushed BEFORE bail, so the failure is collected
            // normally), `bail()` (activates bail mode for subsequent
            // rules), `email()` (fails — this is the first failure
            // AFTER bail and would stop further rules, but there are
            // no further rules in this chain). Both the min and the
            // email errors are present in the final bag.
            const schema = v.schema({
                identifier: v.string().required().min(20).bail().email(),
            });

            const result = await schema.validateWithoutThrow({ identifier: "x" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                const errors = result.errors.all().identifier!;
                expect(errors).toContain("Must be at least 20 characters.");
                expect(errors).toContain("Must be a valid email address.");
            }
        });

        test("the first failure AFTER `.bail()` stops subsequent rules", async () => {
            // Order: `required()` (passes), `bail()` (activates),
            // `min(20)` (fails — first failure after bail, stops the
            // chain), `email()` (never runs). Only the min error is
            // recorded.
            const schema = v.schema({
                identifier: v.string().required().bail().min(20).email(),
            });

            const result = await schema.validateWithoutThrow({ identifier: "x" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.all()).toEqual({
                    identifier: ["Must be at least 20 characters."],
                });
            }
        });
    });

    describe("`.bailOnFirstError()` (schema-level)", () => {
        test("validation stops after the first field that produces any error", async () => {
            const schema = v.schema({
                name:  v.string().required(),
                email: v.string().required(),
                age:   v.number().required(),
            }).bailOnFirstError();

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(false);
            if (!result.success)
            {
                // Only `name` should appear — `email` and `age` were skipped.
                expect(Object.keys(result.errors.all())).toEqual(["name"]);
            }
        });
    });

    describe("`v.ref(...)` cross-field comparisons", () => {
        test("`equalTo(v.ref('password'))` passes when the values match", async () => {
            const schema = v.schema({
                password:        v.string().required().min(8),
                passwordConfirm: v.string().required().equalTo(v.ref("password")),
            });

            const result = await schema.validateWithoutThrow({
                password: "supersecret",
                passwordConfirm: "supersecret",
            });

            expect(result.success).toBe(true);
        });

        test("`equalTo(v.ref('password'))` fails with `:reference` substituted into the message", async () => {
            const schema = v.schema({
                password:        v.string().required().min(8),
                passwordConfirm: v.string().required().equalTo(v.ref("password")),
            });

            const result = await schema.validateWithoutThrow({
                password: "supersecret",
                passwordConfirm: "different",
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().passwordConfirm).toBe("Must equal password.");
            }
        });

        test("`greaterThan(v.ref('min'))` enforces a numeric upper-vs-lower constraint", async () => {
            const schema = v.schema({
                min: v.number().required(),
                max: v.number().required().greaterThan(v.ref("min")),
            });

            const okResult = await schema.validateWithoutThrow({ min: 3, max: 7 });
            expect(okResult.success).toBe(true);

            const failResult = await schema.validateWithoutThrow({ min: 5, max: 5 });
            expect(failResult.success).toBe(false);
            if (!failResult.success)
            {
                expect(failResult.errors.first().max).toBe("Must be greater than min.");
            }
        });
    });

    describe("`.refine(...)` whole-shape constraints", () => {
        test("a refinement runs only when every field validates, and surfaces at the schema root by default", async () => {
            const schema = v.schema({
                email: v.string().optional(),
                phone: v.string().optional(),
                slack: v.string().optional(),
            }).refine(
                function(data) { return Boolean(data.email || data.phone || data.slack); },
                { message: "At least one contact method is required." }
            );

            const failResult = await schema.validateWithoutThrow({});

            expect(failResult.success).toBe(false);
            if (!failResult.success)
            {
                expect(failResult.errors.has("")).toBe(true);
                expect(failResult.errors.first()[""]).toBe("At least one contact method is required.");
            }

            const okResult = await schema.validateWithoutThrow({ email: "x@y.z" });
            expect(okResult.success).toBe(true);
        });

        test("a refinement that throws synchronously is treated as a failure (not an unhandled crash)", async () => {
            // Regression: `SchemaValidator.runRefinements` previously
            // called `await Promise.resolve(refinement.predicate(...))`
            // with no try/catch. A predicate that threw synchronously
            // would surface the throw as an unhandled rejection up
            // through the validation call, escape into
            // `DefaultExceptionHandler`, and produce a 500 response —
            // even though the user clearly meant "this refinement
            // didn't pass". The fix wraps the predicate call in
            // try/catch and treats any throw the same as `return false`,
            // recording the configured failure at the configured path.
            const schema = v.schema({
                value: v.string().required(),
            }).refine(
                function() { throw new Error("refinement is misconfigured"); },
                { message: "Refinement failed.", field: "value" }
            );

            const result = await schema.validateWithoutThrow({ value: "anything" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().value).toBe("Refinement failed.");
            }
        });

        test("a refinement that returns a rejected Promise is treated as a failure (async path)", async () => {
            // Sibling case to the sync throw — an async predicate that
            // rejects (e.g. an awaited service call throws) must follow
            // the same path. Pre-fix this also surfaced as a 500.
            const schema = v.schema({
                value: v.string().required(),
            }).refine(
                async function() { throw new Error("async failure inside refinement"); },
                { message: "Async refinement failed.", field: "value" }
            );

            const result = await schema.validateWithoutThrow({ value: "anything" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().value).toBe("Async refinement failed.");
            }
        });

        test("the underlying thrown error is NOT leaked into the validation response body", async () => {
            // Security-adjacent contract: the throw is intentionally
            // swallowed (only the configured message is surfaced) so
            // a TypeError or a downstream service's internal message
            // can't leak into the 422 response. Userland predicates
            // are arbitrary callbacks and may carry sensitive
            // information in their thrown messages.
            const internalSecret = "internal error: db password leaked";
            const schema = v.schema({
                value: v.string().required(),
            }).refine(
                function() { throw new Error(internalSecret); },
                { message: "Could not verify constraint." }
            );

            const result = await schema.validateWithoutThrow({ value: "x" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                const errors = result.errors.all();
                const allMessages = Object.values(errors).flat().join(" | ");
                expect(allMessages).not.toContain(internalSecret);
            }
        });

        test("a throwing refinement does not short-circuit other refinements — every predicate still runs", async () => {
            // The existing contract is "every refinement runs so the
            // user sees all cross-field errors at once". The new
            // try/catch must preserve that contract — a thrown
            // predicate must not prevent the next predicate from
            // executing.
            const schema = v.schema({
                a: v.string().required(),
                b: v.string().required(),
            })
                .refine(
                    function() { throw new Error("first refinement crashed"); },
                    { message: "First failed.", field: "a" }
                )
                .refine(
                    function() { return false; },
                    { message: "Second failed.", field: "b" }
                );

            const result = await schema.validateWithoutThrow({ a: "x", b: "y" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().a).toBe("First failed.");
                expect(result.errors.first().b).toBe("Second failed.");
            }
        });

        test("a passing refinement that follows a throwing one still records a clean pass for itself", async () => {
            // Inverse of the previous test — a refinement that
            // returns true after a throwing one must NOT pick up the
            // earlier error. The two are independent.
            const schema = v.schema({
                a: v.string().required(),
                b: v.string().required(),
            })
                .refine(
                    function() { throw new Error("first refinement crashed"); },
                    { message: "First failed.", field: "a" }
                )
                .refine(
                    function() { return true; },
                    { message: "Second failed.", field: "b" }
                );

            const result = await schema.validateWithoutThrow({ a: "x", b: "y" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("a")).toBe(true);
                expect(result.errors.has("b")).toBe(false);
            }
        });
    });

    describe("number / boolean / array / date primitives", () => {
        test("number field validates integer + range constraints", async () => {
            const schema = v.schema({
                age: v.number().required().integer().between(18, 120),
            });

            const ok = await schema.validateWithoutThrow({ age: 30 });
            expect(ok.success).toBe(true);

            const fail = await schema.validateWithoutThrow({ age: 17 });
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().age).toBe("Must be between 18 and 120.");
            }
        });

        test("boolean field rejects non-boolean input", async () => {
            const schema = v.schema({
                accepted: v.boolean().required(),
            });

            const fail = await schema.validateWithoutThrow({ accepted: "yes" });
            expect(fail.success).toBe(false);
        });

        test("array field validates per-item and writes errors at indexed paths", async () => {
            const schema = v.schema({
                tags: v.array(v.string().required().min(2)).min(1),
            });

            const fail = await schema.validateWithoutThrow({ tags: ["ok", "x"] });
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.has("tags.1")).toBe(true);
            }
        });

        test("array field's type-error message substitutes `:attribute` and respects a `<field>.type` override", async () => {
            // Regression: `ArrayField.executeValidation` previously emitted
            // its non-array type error as a raw string, skipping placeholder
            // substitution and the `<field>.type` override path. After
            // routing through the shared `resolveBuiltInMessage` helper,
            // both behaviours match every other field type.
            const schema = v.schema({
                tags: v.array(v.string().required()),
            });

            const defaultRun = await schema.validateWithoutThrow({ tags: "not-an-array" });
            expect(defaultRun.success).toBe(false);
            if (!defaultRun.success)
            {
                expect(defaultRun.errors.first().tags).toBe("The tags field must be an array.");
            }

            const overrideRun = await schema.runWithMessages(
                { tags: "not-an-array" },
                { "tags.type": "Tags must be a list." },
                {},
                null
            );
            expect(overrideRun.success).toBe(false);
            if (!overrideRun.success)
            {
                expect(overrideRun.errors.first().tags).toBe("Tags must be a list.");
            }
        });

        test("array field with a nullable inner item validator keeps null slots in the validated output", async () => {
            // Regression: `ArrayField.executeValidation` previously pushed a
            // `null as InferFieldOutput<Item>` slot inline for every
            // `kind:"null"` outcome from the inner validator. That cast
            // was unguarded — if the runtime `nullableField` flag ever
            // drifted from the type-level `IsNullable` generic, the cast
            // would silently widen the array's element type. The fix
            // promotes `FieldValidator.isNullable()` to a `this is
            // FieldValidator<..., true>` type predicate and routes the
            // null-push through a guarded `pushNullItemSlot` helper that
            // asserts the invariant before pushing. This test pins the
            // happy path: `v.array(v.string().nullable())` accepts an
            // input with null slots and surfaces them in the output.
            const schema = v.schema({
                tags: v.array(v.string().nullable()),
            });

            const ok = await schema.validateWithoutThrow({ tags: ["a", null, "c"] });

            expect(ok.success).toBe(true);
            if (ok.success)
            {
                expect(ok.data.tags).toEqual(["a", null, "c"]);

                // Compile-time check: the inferred element type for the
                // validated tags array structurally includes `null`, so
                // assigning to `Array<string | null>` is sound. This
                // would fail to compile if the inner field's nullability
                // were ever dropped from the InferFieldOutput pipeline.
                const tags: Array<string | null> = ok.data.tags;
                void tags;
            }
        });

        test("array field with a non-nullable inner item validator rejects null slots at the indexed path", async () => {
            // The protection side of the same regression: a non-nullable
            // inner validator must surface a typed error for a null slot
            // rather than the historical cast silently widening the
            // result array. `FieldValidator.executeValidation` already
            // emits `kind:"error"` for null against a non-nullable field;
            // this test pins the surfaced error path so a future change
            // can't accidentally restore silent widening.
            const schema = v.schema({
                tags: v.array(v.string().required()),
            });

            const fail = await schema.validateWithoutThrow({ tags: ["a", null, "c"] });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.has("tags.1")).toBe(true);
                expect(fail.errors.first()["tags.1"]).toBe("This tags 1 must not be null.");
            }
        });

        test("array field with an optional inner item preserves positions by pushing undefined for absent slots", async () => {
            // Regression: `ArrayField.executeValidation` previously
            // skipped the slot entirely whenever an item validator
            // yielded `kind:"absent"` (which fires for `.optional()`
            // items with no value). The output array would be SHORTER
            // than the input — input `['a', undefined, 'c']` produced
            // output `['a', 'c']`, and any caller iterating output by
            // index against the original input would silently
            // misalign. The fix pushes `undefined` for the absent
            // outcome so positional correspondence is preserved.
            const schema = v.schema({
                tags: v.array(v.string().optional()),
            });

            const result = await schema.validateWithoutThrow({
                tags: ["a", undefined, "c"],
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.tags).toHaveLength(3);
                expect(result.data.tags[0]).toBe("a");
                expect(result.data.tags[1]).toBeUndefined();
                expect(result.data.tags[2]).toBe("c");
            }
        });

        test("array field with optional+rule items still surfaces failures at indices that align with the input", async () => {
            // The protection side of the same regression: index-aligned
            // error paths must keep working when absent slots appear
            // earlier in the array. Pre-fix, an absent item at index 1
            // would have skipped the slot in the output, but errors
            // would still be reported against input indices — fine
            // here, but the divergence between input-indexed errors
            // and compacted output was the underlying mismatch the
            // fix removes. This test pins the post-fix invariant:
            // input position N <-> output position N <-> error path
            // `field.N`.
            const schema = v.schema({
                amounts: v.array(v.number().optional().min(0)),
            });

            const fail = await schema.validateWithoutThrow({
                amounts: [10, undefined, -5, undefined, 20],
            });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                // The negative number is at INPUT index 2 — the error
                // must reference `amounts.2`, not `amounts.1` (which
                // it would under the old compacting behaviour with
                // input-indexed errors).
                expect(fail.errors.has("amounts.2")).toBe(true);
            }
        });

        test("array field with a required inner item rejects undefined slots (existing contract)", async () => {
            // Pinned to make sure the absent-handling change doesn't
            // accidentally accept undefined slots when the inner field
            // wasn't marked optional. The existing "required" failure
            // path must still fire.
            const schema = v.schema({
                tags: v.array(v.string().required()),
            });

            const fail = await schema.validateWithoutThrow({
                tags: ["a", undefined, "c"],
            });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.has("tags.1")).toBe(true);
            }
        });

        test("date field parses ISO strings and enforces ordering", async () => {
            const schema = v.schema({
                startsAt: v.date().required(),
                endsAt:   v.date().required().after(v.ref("startsAt")),
            });

            const ok = await schema.validateWithoutThrow({ startsAt: "2026-01-01", endsAt: "2026-01-02" });
            expect(ok.success).toBe(true);

            const fail = await schema.validateWithoutThrow({ startsAt: "2026-01-02", endsAt: "2026-01-01" });
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().endsAt).toBe("Must be after startsAt.");
            }
        });

        test("date field rejects partial ISO 8601 strings (year-only, year-month, week-only, time-only)", async () => {
            // Regression: `DateTimeAdapter.parseIso` delegated straight to
            // Luxon's `DateTime.fromISO`, which is ISO-compliant but
            // permissive — it accepts reduced-precision inputs like
            // "2024" (year only), "2024-01" (year-month), and
            // "2024-W21" (week without day) by silently rounding to
            // January 1st (or the first day of the week) at midnight.
            // For `v.date()` that means an API expecting "2024-05-09"
            // would accept "2024" without complaint. Likewise time-only
            // inputs like "09:24:15" resolved to "today + that time",
            // which is rarely what userland means by a date.
            //
            // The fix pre-filters input against `FULL_ISO_DATE_FORM` so
            // anything that doesn't carry at least day-level precision
            // is rejected before Luxon ever sees it. This test pins
            // each partial form to a type-error outcome at the field
            // path.
            const schema = v.schema({
                when: v.date().required(),
            });

            const partialInputs = [
                "2024",          // year only — historically parsed as 2024-01-01
                "2024-01",       // year-month — historically parsed as 2024-01-01
                "2024-W21",      // year-week extended (no weekday)
                "2024W21",       // year-week basic (no weekday)
                "+002024",       // extended-year only
                "09:24:15",      // time only — historically resolved against "today"
            ];

            for (const input of partialInputs)
            {
                const fail = await schema.validateWithoutThrow({ when: input });

                expect(fail.success).toBe(false);
                if (!fail.success)
                {
                    expect(fail.errors.first().when).toBe("The when field must be a valid date.");
                }
            }
        });

        test("date field still accepts every full-precision ISO 8601 form Luxon supports", async () => {
            // The protection side of the same regression: the regex
            // gate must not be too tight. Every ISO 8601 form that
            // carries at least day-level precision — extended and
            // basic calendar dates, extended and basic ordinal dates,
            // extended and basic week dates with weekday, extended-year
            // notation, and any of those followed by a `T`-prefixed
            // time component — must still parse cleanly.
            const schema = v.schema({
                when: v.date().required(),
            });

            const fullInputs = [
                "2024-05-09",                    // extended calendar
                "2024-05-09T12:00:00Z",          // extended calendar + UTC time
                "2024-05-09T12:00:00.500+05:30", // extended calendar + offset time
                "2024-05-09T12",                 // extended calendar + truncated time
                "20240509",                      // basic calendar
                "20240509T120000Z",              // basic calendar + UTC time
                "2024-130",                      // extended ordinal (day-of-year)
                "2024130",                       // basic ordinal
                "2024-W21-3",                    // extended week date
                "2024W213",                      // basic week date
                "+002024-05-09",                 // extended-year calendar
            ];

            for (const input of fullInputs)
            {
                const ok = await schema.validateWithoutThrow({ when: input });

                expect(ok.success).toBe(true);
                if (ok.success)
                {
                    expect(ok.data.when).toBeInstanceOf(Date);
                    expect(Number.isNaN(ok.data.when.getTime())).toBe(false);
                }
            }
        });

        test("password field enforces min length plus composition checks", async () => {
            const schema = v.schema({
                password: v.password().required().min(8).letters().mixedCase().numbers().symbols(),
            });

            const ok = await schema.validateWithoutThrow({ password: "Sup3r$ecret" });
            expect(ok.success).toBe(true);

            const fail = await schema.validateWithoutThrow({ password: "weak" });
            expect(fail.success).toBe(false);
        });

        test("enum field narrows to the literal union and rejects out-of-set values", async () => {
            const schema = v.schema({
                role: v.enum(["admin", "user"] as const).required(),
            });

            const ok = await schema.validateWithoutThrow({ role: "admin" });
            expect(ok.success).toBe(true);
            if (ok.success)
            {
                // Compile-time narrowing: ok.data.role is 'admin' | 'user'
                const role: "admin" | "user" = ok.data.role;
                expect(role).toBe("admin");
            }

            const fail = await schema.validateWithoutThrow({ role: "guest" });
            expect(fail.success).toBe(false);
        });
    });

    describe("per-rule `.message(...)` chain method", () => {
        test("overrides the default failure message for the most-recently-pushed rule", async () => {
            const schema = v.schema({
                slug: v.string().required().min(3).message("Slug must be at least :min characters long."),
            });

            const fail = await schema.validateWithoutThrow({ slug: "x" });
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().slug).toBe("Slug must be at least 3 characters long.");
            }
        });
    });

    describe("presence-state coherence across .required() / .optional() / .default() chain ordering", () => {
        // Regression: previously `required()` and `optional()` only flipped
        // `optionalField` and left `hasDefaultValue` set, so chains like
        // `.default(x).required()` type-promised "user must provide" while
        // the runtime silently fell back to the default. The fix routes
        // every presence-state mutation through coherent helpers
        // (`markRequired` / `markOptional` / `markDefault`) so the latest
        // chain call always wins and type + runtime stay aligned.

        test(".default(x).required() — missing value reports a required error (default does NOT apply)", async () => {
            const schema = v.schema({
                role: v.string().default("guest").required(),
            });

            const fail = await schema.validateWithoutThrow({});

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().role).toBe("The role field is required.");
            }
        });

        test(".default(x).optional() — missing value is absent in output (default does NOT apply)", async () => {
            const schema = v.schema({
                role: v.string().default("guest").optional(),
            });

            const ok = await schema.validateWithoutThrow({});

            expect(ok.success).toBe(true);
            if (ok.success)
            {
                expect(Object.prototype.hasOwnProperty.call(ok.data, "role")).toBe(false);
            }
        });

        test(".required().default(x) — default still wins (latest call) and missing value gets the default", async () => {
            const schema = v.schema({
                role: v.string().required().default("guest"),
            });

            const ok = await schema.validateWithoutThrow({});

            expect(ok.success).toBe(true);
            if (ok.success)
            {
                expect(ok.data.role).toBe("guest");
            }
        });

        test(".optional().default(x) — default still wins (latest call) and missing value gets the default", async () => {
            const schema = v.schema({
                role: v.string().optional().default("guest"),
            });

            const ok = await schema.validateWithoutThrow({});

            expect(ok.success).toBe(true);
            if (ok.success)
            {
                expect(ok.data.role).toBe("guest");
            }
        });
    });

    describe("top-level presence outcomes from runWithMessages / validateWithoutThrow", () => {
        // Regression: `runWithMessages` previously handled only the
        // `value` and `null` outcomes from the top-level
        // `runValidation` call and fell through to a catch-all
        // `failure(errors)` for everything else. When the top-level
        // schema was `.optional()` and the input was `undefined`,
        // `executeValidation` correctly emitted `{ kind: "absent" }`,
        // but the catch-all then surfaced `{ success: false, errors: {} }`
        // — an empty ErrorBag indistinguishable from a real validation
        // failure on another code path. The fix adds an explicit
        // `absent` branch that returns `success(undefined)`, mirroring
        // how the `null` branch returns `success(null)`.

        test("a top-level optional schema returns success(undefined) when input is undefined (NOT failure with an empty errors bag)", async () => {
            // Regression: pre-fix this surfaced
            // `{ success: false, errors: {} }` (the empty-ErrorBag
            // failure indistinguishable from a real validation error);
            // post-fix it surfaces `{ success: true, data: undefined }`.
            const schema = v.schema({
                title: v.string().required(),
            }).optional();

            const result = await schema.validateWithoutThrow(undefined);

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeUndefined();
            }
        });

        test("a top-level optional schema also passes cleanly when input is null (no value, no errors)", async () => {
            // The documented "null body equals no body" top-level
            // special case: `v.schema().optional()` (not `.nullable()`)
            // treats a null input the same as `undefined`. This is
            // implemented at the request boundary by `runWithMessages`
            // which coerces `null` to `undefined` before the standard
            // pipeline runs, so the rest of the validator (nested
            // fields, nested schemas) keeps strict `null != absent`
            // semantics. The coercion only applies when nullable is
            // OFF — `.nullable()` schemas legitimately want to see a
            // real null and produce `success(null)` instead.
            const schema = v.schema({
                title: v.string().required(),
            }).optional();

            const result = await schema.validateWithoutThrow(null);

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeUndefined();
            }
        });

        test("a top-level nullable schema returns success(null) when input is null (existing contract, pinned)", async () => {
            // The pre-existing `null` branch in runWithMessages —
            // pinned alongside the new `absent` branch so a future
            // refactor can't accidentally merge them and lose either
            // contract.
            const schema = v.schema({
                title: v.string().required(),
            }).nullable();

            const result = await schema.validateWithoutThrow(null);

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toBeNull();
            }
        });

        test("a top-level required schema with undefined input still fails with the canonical 'expected payload' error", async () => {
            // The non-optional path must still surface a real error —
            // the new `absent` branch should not relax the existing
            // requirement contract.
            const schema = v.schema({
                title: v.string().required(),
            });

            const result = await schema.validateWithoutThrow(undefined);

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()[""]).toBe("Expected an object payload.");
            }
        });

        test("a schema whose fields are ALL optional, given an empty object input, returns success({}) — distinct from the top-level optional case above", async () => {
            // Pin the distinction the original review comment got
            // close to but slightly wrong: an empty object input on
            // a non-optional schema with all-optional fields is a
            // clean `success({})` (the schema's executeValidation
            // returns `kind:"value"` with an empty validated object,
            // since absent FIELDS are simply omitted from the
            // output). This was never the bug — the bug was reserved
            // to the top-level optional + undefined-input case.
            const schema = v.schema({
                title: v.string().optional(),
                tags:  v.string().optional(),
            });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data).toEqual({});
            }
        });

        test("`v.validate(...)` (throwing entry point) returns undefined for the same top-level optional + undefined-input case", async () => {
            // The throwing entry point must follow the same contract
            // as `validateWithoutThrow` — pre-fix it would have thrown a
            // ValidationException with an empty errors bag, which is
            // a baffling failure for the caller. Post-fix it returns
            // the validated value (undefined) cleanly.
            const schema = v.schema({
                title: v.string().required(),
            }).optional();

            const data = await schema.validate(undefined);

            expect(data).toBeUndefined();
        });
    });
});
