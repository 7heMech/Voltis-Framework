import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { ModuleDiscoverer } from "@voltis/modules/System/ModuleRegistry/ModuleDiscoverer";
import {
    userlandModuleFileGlob,
    userlandModuleFilePattern,
} from "@voltis/modules/System/ModuleRegistry/UserlandModuleConventions";

async function writeFixtureFile(absolutePath: string, contents: string = ""): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

describe("ModuleDiscoverer", () => {
    let tempBasePath: string;

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-module-discoverer-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("discover", () => {
        test("finds each modules/<Name>/<Name>Module.ts file at the one-level depth", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/BillingModule.ts"));
            await writeFixtureFile(joinPath(tempBasePath, "modules/Calendar/CalendarModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            const relativePaths = discovered.map((file) => file.relativePath).sort();

            expect(relativePaths).toEqual([
                "modules/Billing/BillingModule.ts",
                "modules/Calendar/CalendarModule.ts",
            ]);
        });

        test("does NOT discover module files nested deeper than one level (current MVP rule)", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/Sub/NestedModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            expect(discovered).toEqual([]);
        });

        test("does not discover a basename of exactly Module.ts (prefix before Module.ts is required)", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/Module.ts"));
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/BillingModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            const relativePaths = discovered.map((file) => file.relativePath).sort();

            expect(relativePaths).toEqual(["modules/Billing/BillingModule.ts"]);
            expect(userlandModuleFilePattern.test("modules/Billing/Module.ts")).toBe(false);
            expect(new Bun.Glob(userlandModuleFileGlob).match("modules/Billing/Module.ts")).toBe(false);
        });

        test("throws with a clear error when a single module directory contains multiple *Module.ts files", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/BillingModule.ts"));
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/LegacyBillingModule.ts"));

            const discoverer = new ModuleDiscoverer();

            await expect(discoverer.discover(tempBasePath)).rejects.toThrow(
                /Each userland module must contain exactly one \*Module\.ts file/
            );
        });

        test("returns an empty array when no module files exist", async () => {
            const discoverer = new ModuleDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            expect(discovered).toEqual([]);
        });

        test("returns absolute and relative paths for each discovered module file", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Calendar/CalendarModule.ts"));

            const discoverer = new ModuleDiscoverer();
            const [discoveredFile] = await discoverer.discover(tempBasePath);

            expect(discoveredFile?.relativePath).toBe("modules/Calendar/CalendarModule.ts");
            expect(discoveredFile?.absolutePath.endsWith("modules/Calendar/CalendarModule.ts")).toBe(true);
        });
    });
});
