import { describe, expect, test } from "bun:test";

import { CommandValidation } from "#voltis/modules/Console/Validation/CommandValidation";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * `validateParsedInput()` is the console entry point into the shared
 * `ValidationDefinition` pipeline: coerce the flat parsed-argv record
 * per top-level schema field, then run `prepare()` → schema. These
 * tests pin the coerce-then-validate wiring end to end — the shared
 * pipeline hooks themselves (`messages()`, `attributes()`, async
 * `prepare()` semantics) are covered by the RequestValidation suite,
 * so only one console-side spot check per hook lives here.
 */

class DeployValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            service:  v.string().required(),
            replicas: v.number().required().min(1),
            force:    v.boolean().required(),
            ports:    v.array(v.number()).required(),
        });
    }
}

/**
 * Drives `validateParsedInput` and returns the flat error map from
 * the thrown `ValidationException`. Re-throws anything else and fails
 * loudly if the call unexpectedly succeeds.
 */
async function captureValidationErrors(
    validation: CommandValidation,
    parsedValues: Readonly<Record<string, unknown>>
): Promise<Readonly<Record<string, string[]>>>
{
    try
    {
        await validation.validateParsedInput(parsedValues);
    }
    catch (caught)
    {
        if (caught instanceof ValidationException)
        {
            return caught.errors;
        }

        throw caught;
    }

    throw new Error("Expected validateParsedInput() to throw a ValidationException, but it returned successfully.");
}

describe("CommandValidation.validateParsedInput()", () => {
    describe("coerce-then-validate wiring — the happy path", () => {
        test("a valid argv record returns the typed payload with strings coerced to the schema's numbers and booleans", async () => {
            const data = await new DeployValidation().validateParsedInput({
                service:  "api",
                replicas: "3",
                force:    "yes",
                ports:    ["8080", "9090"],
            });

            expect(data).toEqual({
                service:  "api",
                replicas: 3,
                force:    true,
                ports:    [8080, 9090],
            });
        });

        test("a boolean flag value from the parser passes through the boolean field without re-coercion", async () => {
            const data = await new DeployValidation().validateParsedInput({
                service:  "api",
                replicas: "1",
                force:    true,
                ports:    [],
            });

            expect(data.force).toBe(true);
        });

        test("coercion runs before the rules — a numeric string failing a bounds rule is rejected by the bounds check, not the number type check", async () => {
            // "0" coerces cleanly to the number 0 and then fails
            // `.min(1)`. If coercion had NOT happened first, the string
            // "0" would have tripped the type check instead — so the
            // min message is the proof that coerced values reach the
            // rule stack.
            const errors = await captureValidationErrors(new DeployValidation(), {
                service:  "api",
                replicas: "0",
                force:    "yes",
                ports:    [],
            });

            expect(errors.replicas?.[0]).toBe("Must be at least 1.");
        });
    });

    describe("failure paths — non-fixing coercion means the schema judges the real input", () => {
        test("an uncoercible number string rejects via the number type check, keyed by field name", async () => {
            const errors = await captureValidationErrors(new DeployValidation(), {
                service:  "api",
                replicas: "abc",
                force:    "yes",
                ports:    [],
            });

            expect(errors.replicas?.[0]).toBe("The replicas field must be a number.");
        });

        test("the schema pipeline receives the ORIGINAL uncoerced string — never a synthesised NaN", async () => {
            // `prepare()` runs on the coerced record before the schema,
            // so capturing its input observes exactly what coercion
            // produced. The non-fixing contract demands the original
            // string, untouched.
            let observedReplicas: unknown = null;

            class CapturingValidation extends DeployValidation
            {
                public override async prepare(rawData: unknown): Promise<unknown>
                {
                    observedReplicas = (rawData as Record<string, unknown>).replicas;
                    return rawData;
                }
            }

            await captureValidationErrors(new CapturingValidation(), {
                service:  "api",
                replicas: "abc",
                force:    "yes",
                ports:    [],
            });

            expect(observedReplicas).toBe("abc");
            expect(typeof observedReplicas).toBe("string");
        });

        test("an empty-string value for a number field is a present value — the type check fires, not the required check", async () => {
            const errors = await captureValidationErrors(new DeployValidation(), {
                service:  "api",
                replicas: "",
                force:    "yes",
                ports:    [],
            });

            expect(errors.replicas?.[0]).toBe("The replicas field must be a number.");
            expect(errors.replicas?.[0]).not.toContain("required");
        });

        test("a field missing from the parsed record entirely fires the required check, not the type check", async () => {
            const errors = await captureValidationErrors(new DeployValidation(), {
                service: "api",
                force:   "yes",
                ports:   [],
            });

            expect(errors.replicas?.[0]).toBe("The replicas field is required.");
        });

        test("a boolean string outside the accepted literal sets rejects via the boolean type check with the real input untouched", async () => {
            const errors = await captureValidationErrors(new DeployValidation(), {
                service:  "api",
                replicas: "1",
                force:    "maybe",
                ports:    [],
            });

            expect(errors.force?.[0]).toBe("The force field must be a boolean.");
        });
    });

    describe("shared pipeline hooks — one console-side spot check each", () => {
        test("prepare() receives the coerced record and its transformed return value is what the schema validates", async () => {
            let replicasSeenByPrepare: unknown = null;

            class NormalisingValidation extends DeployValidation
            {
                public override async prepare(rawData: unknown): Promise<unknown>
                {
                    const record = rawData as Record<string, unknown>;
                    replicasSeenByPrepare = record.replicas;

                    return { ...record, service: (record.service as string).toLowerCase() };
                }
            }

            const data = await new NormalisingValidation().validateParsedInput({
                service:  "API",
                replicas: "3",
                force:    "yes",
                ports:    [],
            });

            // Coercion happened BEFORE prepare(): the hook saw 3, not "3".
            expect(replicasSeenByPrepare).toBe(3);
            expect(data.service).toBe("api");
        });

        test("messages() overrides the type-check message via the <field>.type key", async () => {
            class CustomMessageValidation extends DeployValidation
            {
                public override messages(): Record<string, string>
                {
                    return { "replicas.type": "Replicas must be a whole number of instances." };
                }
            }

            const errors = await captureValidationErrors(new CustomMessageValidation(), {
                service:  "api",
                replicas: "abc",
                force:    "yes",
                ports:    [],
            });

            expect(errors.replicas?.[0]).toBe("Replicas must be a whole number of instances.");
        });
    });

    describe("adversarial input shapes", () => {
        test("a surrogate-pair string survives the full pipeline byte-identical", async () => {
            const data = await new DeployValidation().validateParsedInput({
                service:  "café \u{1F642}",
                replicas: "1",
                force:    "yes",
                ports:    [],
            });

            expect(data.service).toBe("café \u{1F642}");
            expect(data.service.length).toBe(7);
        });

        test("a '__proto__'-keyed entry in the parsed record neither pollutes Object.prototype nor leaks into the validated payload", async () => {
            const hostileValues = JSON.parse(
                "{\"__proto__\": \"polluted\", \"service\": \"api\", \"replicas\": \"1\", \"force\": \"yes\", \"ports\": []}"
            ) as Record<string, unknown>;

            const data = await new DeployValidation().validateParsedInput(hostileValues);

            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            // The schema strips keys it does not declare, so the hostile
            // key never reaches the typed payload.
            expect(Object.hasOwn(data, "__proto__")).toBe(false);
            expect(data).toEqual({ service: "api", replicas: 1, force: true, ports: [] });
        });

        test("keys not declared in the schema are stripped from the validated payload", async () => {
            const data = await new DeployValidation().validateParsedInput({
                service:  "api",
                replicas: "1",
                force:    "yes",
                ports:    [],
                stray:    "value",
            });

            expect(Object.hasOwn(data, "stray")).toBe(false);
        });
    });
});
