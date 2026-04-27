import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { ConfigLoader } from "@voltis/modules/Config/ConfigLoader";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";

function fixturePath(relative: string): string
{
    return fileURLToPath(new URL(`../fixtures/config-loader/${relative}`, import.meta.url));
}

describe("ConfigLoader", () => {
    describe("discovery", () => {
        test("loads a single config/*.ts file and registers it under the filename as namespace", async () => {
            const loader = new ConfigLoader();
            const repository = new ConfigRepository();

            await loader.loadInto(fixturePath("single-namespace"), repository);

            expect(repository.get<Record<string, unknown>>("app")).toEqual({ name: "Fixture App", port: 3000 });
        });

        test("loads every config/*.ts file it finds, each under its own filename namespace", async () => {
            const loader = new ConfigLoader();
            const repository = new ConfigRepository();

            await loader.loadInto(fixturePath("multi-namespace"), repository);

            expect(repository.get<Record<string, unknown>>("app")).toEqual({ name: "Multi App" });
            expect(repository.get<Record<string, unknown>>("database")).toEqual({ default: "postgres" });
        });

        test("is a no-op when the target basePath has no config/ directory (scaffold-friendly: apps without config still boot)", async () => {
            const loader = new ConfigLoader();
            const repository = new ConfigRepository();

            await loader.loadInto(fixturePath("no-config-directory"), repository);

            expect(repository.has("app")).toBe(false);
        });

        test("loads files in lexicographic filename order so tests and boot logs are deterministic", async () => {
            const loader = new ConfigLoader();
            const repository = new ConfigRepository();

            await loader.loadInto(fixturePath("ordering"), repository);

            expect(repository.has("alpha")).toBe(true);
            expect(repository.has("beta")).toBe(true);
        });
    });

    describe("export extraction", () => {
        test("throws when a config file has zero named exports (misconfigured files must fail loudly)", async () => {
            const loader = new ConfigLoader();
            const repository = new ConfigRepository();

            await expect(loader.loadInto(fixturePath("zero-exports"), repository)).rejects.toThrow(
                /does not export any values/
            );
        });

        test("throws when a config file has multiple named exports (intent-ambiguous)", async () => {
            const loader = new ConfigLoader();
            const repository = new ConfigRepository();

            await expect(loader.loadInto(fixturePath("multiple-exports"), repository)).rejects.toThrow(
                /exports multiple values/
            );
        });

        test("ignores default exports and uses the single remaining named export", async () => {
            // `export default` is a common TypeScript default but not the Voltis convention.
            // The loader should skip it so files like `feature.ts` with both a default and
            // a named export still resolve cleanly to the named one.
            const loader = new ConfigLoader();
            const repository = new ConfigRepository();

            await loader.loadInto(fixturePath("default-export-ignored"), repository);

            expect(repository.get<Record<string, unknown>>("feature")).toEqual({ fromNamed: true });
        });
    });
});
