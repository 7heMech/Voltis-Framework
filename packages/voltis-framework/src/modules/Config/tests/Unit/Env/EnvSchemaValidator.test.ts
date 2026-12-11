import { describe, expect, test } from "bun:test";
import { EnvSchemaValidator } from "#voltis/modules/Config/Env/EnvSchemaValidator";
import { EnvValidationError } from "#voltis/modules/Config/Env/EnvValidationError";
import { StubEnvReader } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

function createValidator(stubEnv: Readonly<Record<string, string | undefined>>): EnvSchemaValidator
{
    return new EnvSchemaValidator(new StubEnvReader(stubEnv));
}

describe("EnvSchemaValidator", () => {
    describe("string fields", () => {
        test("passes the raw string through unchanged when the env var is set", () => {
            const validator = createValidator({ APP_NAME: "My App" });

            const result = validator.validate({
                APP_NAME: { type: "string" },
            });

            expect(result).toEqual({ APP_NAME: "My App" });
        });

        test("uses the schema default when the env var is missing", () => {
            const validator = createValidator({});

            const result = validator.validate({
                APP_NAME: { type: "string", default: "fallback" },
            });

            expect(result).toEqual({ APP_NAME: "fallback" });
        });

        test("preserves an explicit empty string instead of falling back to the schema default", () => {
            // A user setting `APP_NAME=` in .env made an explicit choice. The validator
            // must preserve that value instead of silently replacing it with a default.
            const validator = createValidator({ APP_NAME: "" });

            const result = validator.validate({
                APP_NAME: { type: "string", default: "fallback" },
            });

            expect(result).toEqual({ APP_NAME: "" });
        });

        test("rejects an explicit empty string when allowEmpty is false", () => {
            const validator = createValidator({ SECRET_KEY: "" });

            expect(() => validator.validate({
                SECRET_KEY: { type: "string", allowEmpty: false },
            })).toThrow(EnvValidationError);
        });

        test("reports a clear validation issue when a string field disallows empty values", () => {
            const validator = createValidator({ SECRET_KEY: "" });

            try
            {
                validator.validate({
                    SECRET_KEY: { type: "string", allowEmpty: false },
                });
                throw new Error("validate() should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvValidationError);
                const envError = error as EnvValidationError;
                expect(envError.issues).toHaveLength(1);
                expect(envError.issues[0]?.variableName).toBe("SECRET_KEY");
                expect(envError.issues[0]?.message).toContain("non-empty string");
            }
        });
    });

    describe("number fields", () => {
        test("coerces a valid numeric string to a number", () => {
            const validator = createValidator({ APP_PORT: "3000" });

            const result = validator.validate({
                APP_PORT: { type: "number" },
            });

            expect(result).toEqual({ APP_PORT: 3000 });
        });

        test("coerces a numeric string with decimals to a floating-point number", () => {
            const validator = createValidator({ RATIO: "0.75" });

            const result = validator.validate({
                RATIO: { type: "number" },
            });

            expect(result).toEqual({ RATIO: 0.75 });
        });

        test("coerces a negative numeric string to a negative number", () => {
            const validator = createValidator({ TEMPERATURE: "-5" });

            const result = validator.validate({
                TEMPERATURE: { type: "number" },
            });

            expect(result).toEqual({ TEMPERATURE: -5 });
        });

        test.each([
            [" "],
            ["\t"],
            [" 3000"],
            ["3000 "],
            ["0x10"],
            ["3e2"],
            ["Infinity"],
            ["-Infinity"],
            ["NaN"],
        ])("rejects %p because number env values must be plain decimal strings", (inputValue) => {
            const validator = createValidator({ APP_PORT: inputValue });

            expect(() => validator.validate({ APP_PORT: { type: "number" } })).toThrow(EnvValidationError);
        });

        test("rejects a non-numeric string as a validation issue rather than silently coercing to NaN", () => {
            // Number('abc') returns NaN in JS. Allowing NaN through would let typos
            // reach runtime as silent bugs — the validator must reject this outright.
            const validator = createValidator({ APP_PORT: "abc" });

            expect(() => validator.validate({ APP_PORT: { type: "number" } })).toThrow(EnvValidationError);
        });

        test("rejects an explicit empty string instead of falling back to the schema default", () => {
            const validator = createValidator({ APP_PORT: "" });

            expect(() => validator.validate({
                APP_PORT: { type: "number", default: 3000 },
            })).toThrow(EnvValidationError);
        });

        test("emits a descriptive validation issue when the value is not a valid number", () => {
            const validator = createValidator({ APP_PORT: "abc" });

            try
            {
                validator.validate({ APP_PORT: { type: "number" } });
                throw new Error("validate() should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvValidationError);
                const envError = error as EnvValidationError;
                expect(envError.issues).toHaveLength(1);
                expect(envError.issues[0]?.variableName).toBe("APP_PORT");
                expect(envError.issues[0]?.message).toContain("expected a decimal number");
                expect(envError.issues[0]?.message).toContain("\"abc\"");
            }
        });
    });

    describe("boolean fields", () => {
        test.each([
            ["true", true],
            ["TRUE", true],
            ["True", true],
            ["1", true],
            ["yes", true],
            ["YES", true],
            ["Yes", true],
        ])("coerces %p to boolean true (case-insensitive)", (inputValue, expectedValue) => {
            const validator = createValidator({ APP_DEBUG: inputValue });

            const result = validator.validate({ APP_DEBUG: { type: "boolean" } });

            expect(result).toEqual({ APP_DEBUG: expectedValue });
        });

        test.each([
            ["false", false],
            ["FALSE", false],
            ["False", false],
            ["0", false],
            ["no", false],
            ["NO", false],
            ["No", false],
        ])("coerces %p to boolean false (case-insensitive)", (inputValue, expectedValue) => {
            const validator = createValidator({ APP_DEBUG: inputValue });

            const result = validator.validate({ APP_DEBUG: { type: "boolean" } });

            expect(result).toEqual({ APP_DEBUG: expectedValue });
        });

        test("rejects unrecognised boolean strings like 'maybe' or 'on' rather than silently mapping them", () => {
            // The grammar is deliberately small ('true'/'false'/'1'/'0'/'yes'/'no'). Anything
            // outside that set should fail loudly so typos are caught at boot, not at runtime.
            const validator = createValidator({ APP_DEBUG: "maybe" });

            try
            {
                validator.validate({ APP_DEBUG: { type: "boolean" } });
                throw new Error("validate() should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvValidationError);
                const envError = error as EnvValidationError;
                expect(envError.issues[0]?.variableName).toBe("APP_DEBUG");
                expect(envError.issues[0]?.message).toContain("boolean");
                expect(envError.issues[0]?.message).toContain("\"maybe\"");
            }
        });
    });

    describe("enum fields", () => {
        test("accepts a value that exactly matches one of the declared enum values", () => {
            const validator = createValidator({ APP_ENV: "production" });

            const result = validator.validate({
                APP_ENV: {
                    type: "enum",
                    values: ["development", "production", "test"] as const,
                },
            });

            expect(result).toEqual({ APP_ENV: "production" });
        });

        test("rejects a value that is not in the declared enum values, even if only by case", () => {
            // Enum matching is exact — 'Production' (capital P) is not the same as 'production'.
            const validator = createValidator({ APP_ENV: "Production" });

            expect(() => validator.validate({
                APP_ENV: {
                    type: "enum",
                    values: ["development", "production", "test"] as const,
                },
            })).toThrow(EnvValidationError);
        });

        test("includes the list of allowed values and the received value in the error message for debuggability", () => {
            const validator = createValidator({ APP_ENV: "staging" });

            try
            {
                validator.validate({
                    APP_ENV: {
                        type: "enum",
                        values: ["development", "production", "test"] as const,
                    },
                });
                throw new Error("validate() should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvValidationError);
                const envError = error as EnvValidationError;
                expect(envError.issues[0]?.message).toContain('"development"');
                expect(envError.issues[0]?.message).toContain('"production"');
                expect(envError.issues[0]?.message).toContain('"test"');
                expect(envError.issues[0]?.message).toContain('"staging"');
            }
        });
    });

    describe("optional fields", () => {
        test("skips the variable entirely when it is optional and missing, so it is NOT in the validated env", () => {
            // env() later distinguishes "key missing from snapshot" (→ fall back to call-site)
            // from "key present but undefined" (→ return undefined). Optional+missing must
            // mean the former; otherwise env('X', fallback) would never see `fallback`.
            const validator = createValidator({});

            const result = validator.validate({
                SENTRY_DSN: { type: "string", optional: true },
            });

            expect(Object.prototype.hasOwnProperty.call(result, "SENTRY_DSN")).toBe(false);
        });

        test("uses the value when an optional variable is set", () => {
            const validator = createValidator({ SENTRY_DSN: "https://example.sentry" });

            const result = validator.validate({
                SENTRY_DSN: { type: "string", optional: true },
            });

            expect(result).toEqual({ SENTRY_DSN: "https://example.sentry" });
        });

        test("preserves an explicit empty string for optional string variables", () => {
            const validator = createValidator({ MAIL_PASSWORD: "" });

            const result = validator.validate({
                MAIL_PASSWORD: { type: "string", optional: true },
            });

            expect(result).toEqual({ MAIL_PASSWORD: "" });
        });

        test("uses the default when an optional variable is missing but a default is declared", () => {
            const validator = createValidator({});

            const result = validator.validate({
                LOG_LEVEL: { type: "string", optional: true, default: "info" },
            });

            expect(result).toEqual({ LOG_LEVEL: "info" });
        });
    });

    describe("required fields", () => {
        test("throws a validation error when a required field (no default, no optional) is missing", () => {
            const validator = createValidator({});

            expect(() => validator.validate({
                SECRET_KEY: { type: "string" },
            })).toThrow(EnvValidationError);
        });

        test("names the missing required variable in the validation issue", () => {
            const validator = createValidator({});

            try
            {
                validator.validate({ SECRET_KEY: { type: "string" } });
                throw new Error("validate() should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvValidationError);
                const envError = error as EnvValidationError;
                expect(envError.issues[0]?.variableName).toBe("SECRET_KEY");
                expect(envError.issues[0]?.message).toContain("required");
                expect(envError.issues[0]?.message).toContain("missing");
            }
        });
    });

    describe("aggregated validation errors", () => {
        test("reports every failing variable in a single thrown error (does not stop at the first failure)", () => {
            // Voltis aggregates so developers fix everything in one pass. This is a
            // deliberate trade-off: it does O(n) work even when the first key is already
            // broken, but it spares users from a frustrating one-variable-at-a-time loop.
            const validator = createValidator({
                APP_PORT: "not-a-number",
                APP_DEBUG: "maybe",
                APP_ENV: "staging",
            });

            try
            {
                validator.validate({
                    APP_PORT: { type: "number" },
                    APP_DEBUG: { type: "boolean" },
                    APP_ENV: { type: "enum", values: ["development", "production", "test"] as const },
                });
                throw new Error("validate() should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvValidationError);
                const envError = error as EnvValidationError;
                expect(envError.issues).toHaveLength(3);
                const failingNames = envError.issues.map((issue) => issue.variableName);
                expect(failingNames).toContain("APP_PORT");
                expect(failingNames).toContain("APP_DEBUG");
                expect(failingNames).toContain("APP_ENV");
            }
        });

        test("does NOT include successfully validated variables in the aggregated error", () => {
            const validator = createValidator({
                APP_NAME: "MyApp",
                APP_PORT: "not-a-number",
            });

            try
            {
                validator.validate({
                    APP_NAME: { type: "string" },
                    APP_PORT: { type: "number" },
                });
                throw new Error("validate() should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvValidationError);
                const envError = error as EnvValidationError;
                expect(envError.issues).toHaveLength(1);
                expect(envError.issues[0]?.variableName).toBe("APP_PORT");
            }
        });
    });

    describe("result shape", () => {
        test("returns a frozen record so accidental writes at runtime throw in strict mode", () => {
            const validator = createValidator({ APP_NAME: "MyApp" });

            const result = validator.validate({ APP_NAME: { type: "string" } });

            expect(Object.isFrozen(result)).toBe(true);
        });

        test("returns an empty frozen record when the schema itself is empty (no fields)", () => {
            const validator = createValidator({});

            const result = validator.validate({});

            expect(Object.isFrozen(result)).toBe(true);
            expect(Object.keys(result)).toEqual([]);
        });
    });
});
