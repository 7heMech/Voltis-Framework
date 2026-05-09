import { describe, expect, test } from "bun:test";

import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";
import { v } from "@voltis/modules/Validation/Helpers/v";

describe("Nested schemas + v.array() object shorthand", () => {
    describe("SchemaValidator now extends FieldValidator", () => {
        test("a schema is a FieldValidator instance", () => {
            // Sanity check that the inheritance is in place — without it, `v.array(v.schema(...))`
            // wouldn't compile and `v.array({...})` shorthand couldn't auto-wrap.
            const schema = v.schema({ name: v.string().required() });

            expect(schema).toBeInstanceOf(SchemaValidator);
            expect(schema).toBeInstanceOf(FieldValidator);
        });
    });

    describe("Schema as a nested field on another schema", () => {
        test("a nested schema validates the inner object and emits errors at dot-notation paths", async () => {
            // The user supplies `address: v.schema({...})` — the inner schema runs
            // with a child context whose fieldPath is "address", so its inner
            // fields land at `address.line1`, `address.postcode`, etc.
            const schema = v.schema({
                name: v.string().required(),
                address: v.schema({
                    line1:    v.string().required(),
                    postcode: v.string().required().min(5),
                }),
            });

            const ok = await schema.validateSafe({
                name: "Luke",
                address: { line1: "1 Example St", postcode: "SW1A1AA" },
            });
            expect(ok.success).toBe(true);
            if (ok.success)
            {
                expect(ok.data).toEqual({
                    name: "Luke",
                    address: { line1: "1 Example St", postcode: "SW1A1AA" },
                });
            }

            const fail = await schema.validateSafe({
                name: "Luke",
                address: { line1: "1 Example St", postcode: "x" },
            });
            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first()["address.postcode"]).toBe("Must be at least 5 characters.");
            }
        });

        test("a nested schema rejects a non-object inner value with a typed error at the nested path", async () => {
            const schema = v.schema({
                user: v.schema({ name: v.string().required() }),
            });

            const fail = await schema.validateSafe({ user: "not-an-object" });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first().user).toBe("The user field must be an object.");
            }
        });
    });

    describe("v.array(v.schema({...})) — explicit form (arrays of objects)", () => {
        test("each item is validated against the inner schema and errors land at indexed paths", async () => {
            const schema = v.schema({
                attendees: v.array(v.schema({
                    name:  v.string().required().min(2),
                    email: v.string().required().email(),
                })).min(1),
            });

            const fail = await schema.validateSafe({
                attendees: [
                    { name: "Luke", email: "luke@example.com" },
                    { name: "x",    email: "not-an-email" },
                ],
            });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                const flat = fail.errors.first();
                expect(flat["attendees.1.name"]).toBe("Must be at least 2 characters.");
                expect(flat["attendees.1.email"]).toBe("Must be a valid email address.");
            }
        });
    });

    describe("v.array({...}) — object shorthand (auto-wraps in v.schema)", () => {
        test("the shorthand produces the same validation behaviour as the explicit form", async () => {
            // Both schemas describe the same shape; the test asserts they
            // produce identical error keys and messages on the same input.
            const explicit = v.schema({
                attendees: v.array(v.schema({
                    name:  v.string().required().min(2),
                    email: v.string().required().email(),
                })).min(1),
            });

            const shorthand = v.schema({
                attendees: v.array({
                    name:  v.string().required().min(2),
                    email: v.string().required().email(),
                }).min(1),
            });

            const payload = {
                attendees: [{ name: "x", email: "bad" }],
            };

            const explicitResult = await explicit.validateSafe(payload);
            const shorthandResult = await shorthand.validateSafe(payload);

            expect(explicitResult.success).toBe(false);
            expect(shorthandResult.success).toBe(false);
            if (!explicitResult.success && !shorthandResult.success)
            {
                expect(shorthandResult.errors.all()).toEqual(explicitResult.errors.all());
            }
        });

        test("happy path: the validated payload mirrors the input for arrays of objects", async () => {
            const schema = v.schema({
                tags: v.array({ name: v.string().required(), weight: v.number().required() }),
            });

            const ok = await schema.validateSafe({
                tags: [
                    { name: "dev",    weight: 1 },
                    { name: "design", weight: 2 },
                ],
            });

            expect(ok.success).toBe(true);
            if (ok.success)
            {
                expect(ok.data.tags).toEqual([
                    { name: "dev",    weight: 1 },
                    { name: "design", weight: 2 },
                ]);
            }
        });
    });

    describe("Wildcard custom messages on nested arrays of objects", () => {
        test("a `tags.*.name.required` override matches every concrete `tags.<index>.name` failure", async () => {
            const schema = v.schema({
                tags: v.array({ name: v.string().required(), weight: v.number().required() }).min(1),
            });

            const result = await schema.runWithMessages(
                { tags: [{ weight: 1 }, { weight: 2 }] },
                { "tags.*.name.required": "Each tag needs a name." },
                {},
                null
            );

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first()["tags.0.name"]).toBe("Each tag needs a name.");
                expect(result.errors.first()["tags.1.name"]).toBe("Each tag needs a name.");
            }
        });
    });

    describe("Deeply nested arrays of objects (events.0.attendees.0.name)", () => {
        test("error paths walk through every level of nesting", async () => {
            const schema = v.schema({
                events: v.array({
                    title: v.string().required().min(2),
                    attendees: v.array({
                        name:  v.string().required().min(2),
                        email: v.string().required().email(),
                    }),
                }),
            });

            const fail = await schema.validateSafe({
                events: [
                    {
                        title: "Standup",
                        attendees: [
                            { name: "Luke",  email: "luke@example.com" },
                            { name: "x",     email: "bad" },
                        ],
                    },
                    {
                        title: "x",
                        attendees: [],
                    },
                ],
            });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                const flat = fail.errors.first();
                expect(flat["events.0.attendees.1.name"]).toBe("Must be at least 2 characters.");
                expect(flat["events.0.attendees.1.email"]).toBe("Must be a valid email address.");
                expect(flat["events.1.title"]).toBe("Must be at least 2 characters.");
            }
        });
    });

    describe("Inherited FieldValidator chain on a schema actually runs", () => {
        test(".custom(predicate) on a schema runs against the validated payload and emits at the mount path", async () => {
            // Without the integration fix, .custom() on a schema would
            // silently no-op because executeValidation never invoked
            // the inherited customValidator slot.
            const schema = v.schema({
                start: v.number().required(),
                end:   v.number().required(),
            }).custom(function(data)
            {
                if (data.end <= data.start)
                {
                    return "end must follow start";
                }
                return true;
            });

            const fail = await schema.validateSafe({ start: 5, end: 3 });

            expect(fail.success).toBe(false);
            if (!fail.success)
            {
                expect(fail.errors.first()[""]).toBe("end must follow start");
            }
        });

        test(".when() on a schema preserves both registered refinements and the bailOnFirstError flag", async () => {
            // The clone produced by .when() must carry the schema's
            // own refinements + bailOnFirstError forward, otherwise
            // the conditional branch silently runs with neither.
            const inner = v.schema({
                a: v.number().required(),
                b: v.number().required(),
            })
                .refine(function(d) { return d.a < d.b; }, { message: "a must be less than b" })
                .bailOnFirstError();

            // Wrap the schema in a `.when(...)` that always takes the
            // `then` branch, so the cloned schema is the one that runs.
            // Touch the clone in the branch (no-op) to prove the
            // copied state survived even after re-mutation.
            const conditional = inner.when("anyTrigger", {
                is: function() { return true; },
                then: function(field) { return field; },
            });

            const wrapper = v.schema({
                anyTrigger: v.boolean().optional(),
                payload:    conditional,
            });

            // Both fields missing on `payload` — bailOnFirstError should
            // mean only the first field's error appears.
            const failBail = await wrapper.validateSafe({ anyTrigger: true, payload: {} });
            expect(failBail.success).toBe(false);
            if (!failBail.success)
            {
                const flat = failBail.errors.all();
                expect(Object.keys(flat).filter(function(k) { return k.startsWith("payload."); })).toEqual(["payload.a"]);
            }

            // Refinement should still be in scope on the conditional
            // clone — supplying invalid pair must surface the message.
            const failRefine = await wrapper.validateSafe({ anyTrigger: true, payload: { a: 5, b: 3 } });
            expect(failRefine.success).toBe(false);
            if (!failRefine.success)
            {
                expect(failRefine.errors.first()["payload"]).toBe("a must be less than b");
            }
        });
    });

    describe("Schema-as-field inherits .optional() / .nullable() / .default()", () => {
        test("an optional nested schema is omitted from the output when missing", async () => {
            const schema = v.schema({
                name: v.string().required(),
                profile: v.schema({ bio: v.string().required() }).optional(),
            });

            const ok = await schema.validateSafe({ name: "Luke" });

            expect(ok.success).toBe(true);
            if (ok.success)
            {
                expect(ok.data).toEqual({ name: "Luke" });
                expect(Object.prototype.hasOwnProperty.call(ok.data, "profile")).toBe(false);
            }
        });

        test("a nullable nested schema accepts an explicit null", async () => {
            const schema = v.schema({
                name: v.string().required(),
                profile: v.schema({ bio: v.string().required() }).nullable(),
            });

            const ok = await schema.validateSafe({ name: "Luke", profile: null });

            expect(ok.success).toBe(true);
            if (ok.success)
            {
                expect(ok.data.profile).toBe(null);
            }
        });
    });
});
