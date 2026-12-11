import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { EnvSchemaLoader } from "#voltis/modules/Config/Env/EnvSchemaLoader";

function fixturePath(relative: string): string
{
    return fileURLToPath(new URL(`../../fixtures/env-schema-loader/${relative}`, import.meta.url));
}

describe("EnvSchemaLoader", () => {
    describe("discovery", () => {
        test("loads env.schema.ts from the basePath when the file exists", async () => {
            const loader = new EnvSchemaLoader();

            const schema = await loader.load(fixturePath("valid"));

            expect(schema).not.toBeNull();
            expect(schema).toHaveProperty("APP_NAME");
            expect(schema).toHaveProperty("APP_PORT");
        });

        test("returns null when env.schema.ts is missing (an app may legitimately have no env vars to validate)", async () => {
            const loader = new EnvSchemaLoader();

            const schema = await loader.load(fixturePath("missing"));

            expect(schema).toBeNull();
        });
    });

    describe("validation of the exported value", () => {
        test("throws when env.schema.ts does not export a value named 'envSchema' (enforces the convention)", async () => {
            const loader = new EnvSchemaLoader();

            await expect(loader.load(fixturePath("wrong-export-name"))).rejects.toThrow(/envSchema/);
        });

        test("throws when the 'envSchema' export is not an object (e.g. a string)", async () => {
            const loader = new EnvSchemaLoader();

            await expect(loader.load(fixturePath("wrong-export-shape"))).rejects.toThrow(
                /is not an object/
            );
        });

        test("throws when the 'envSchema' export is an array (arrays are typeof object; reject them explicitly)", async () => {
            const loader = new EnvSchemaLoader();

            await expect(loader.load(fixturePath("array-shape"))).rejects.toThrow(/is not an object/);
        });
    });
});
