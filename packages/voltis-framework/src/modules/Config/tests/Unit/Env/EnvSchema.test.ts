import { describe, expect, test } from "bun:test";
import { defineEnvSchema } from "#voltis/modules/Config/Env/EnvSchema";

describe("defineEnvSchema", () => {
    test("returns the same object it was given, preserving reference identity (identity function)", () => {
        const schemaInput = {
            APP_NAME: { type: "string", default: "voltis" },
        } as const;

        const result = defineEnvSchema(schemaInput);

        expect(result).toBe(schemaInput);
    });

    test("preserves nested literal types in enum values so TypeScript can infer the union", () => {
        // The schema uses `as const` on `values` so the resolved ApplicationEnvironment
        // type narrows to the literal union instead of string. This test exercises the
        // runtime identity; the type-level behaviour is validated by ValidatedEnv.
        const schema = defineEnvSchema({
            APP_ENV: {
                type: "enum",
                values: ["development", "production", "test"] as const,
                default: "development",
            },
        });

        expect(schema.APP_ENV.values).toEqual(["development", "production", "test"]);
        expect(schema.APP_ENV.default).toBe("development");
    });

    test("supports required fields (no default, no optional flag)", () => {
        const schema = defineEnvSchema({
            SECRET_KEY: { type: "string" },
        });

        expect(schema.SECRET_KEY.type).toBe("string");
        expect("default" in schema.SECRET_KEY).toBe(false);
    });

    test("supports optional fields with no default", () => {
        const schema = defineEnvSchema({
            SENTRY_DSN: { type: "string", optional: true },
        });

        expect(schema.SENTRY_DSN.optional).toBe(true);
    });

    test("supports disallowing empty values for string fields", () => {
        const schema = defineEnvSchema({
            SECRET_KEY: { type: "string", allowEmpty: false },
        });

        expect(schema.SECRET_KEY.allowEmpty).toBe(false);
    });
});
