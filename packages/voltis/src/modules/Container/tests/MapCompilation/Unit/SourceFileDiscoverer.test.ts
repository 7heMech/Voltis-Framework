import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { SourceFileDiscoverer } from "@voltis/modules/Container/MapCompilation/SourceFileDiscoverer";

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(joinPath(absolutePath, ".."), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

describe("SourceFileDiscoverer", () => {
    let tempBasePath: string;

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-discoverer-test-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("discover", () => {
        test("returns .ts files found under modules/ and shared/ with absolute + relative paths", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/Service.ts"), "export class Service {}");
            await writeFixtureFile(joinPath(tempBasePath, "shared/Base.ts"), "export class Base {}");

            const discoverer = new SourceFileDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            const relativePaths = discovered.map((file) => file.relativePath).sort();

            expect(relativePaths).toEqual(["modules/Billing/Service.ts", "shared/Base.ts"]);
            for (const discoveredFile of discovered)
            {
                expect(discoveredFile.absolutePath).toContain(tempBasePath);
            }
        });

        test("excludes paths under node_modules, tests, dist, and build", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/Service.ts"), "export class Service {}");
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/node_modules/x/Foo.ts"), "export {}");
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/tests/Service.test.ts"), "");
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/dist/bundle.ts"), "");
            await writeFixtureFile(joinPath(tempBasePath, "modules/Billing/build/Service.ts"), "");

            const discoverer = new SourceFileDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);
            const relativePaths = discovered.map((file) => file.relativePath);

            expect(relativePaths).toContain("modules/Billing/Service.ts");
            expect(relativePaths).not.toContain("modules/Billing/node_modules/x/Foo.ts");
            expect(relativePaths).not.toContain("modules/Billing/tests/Service.test.ts");
            expect(relativePaths).not.toContain("modules/Billing/dist/bundle.ts");
            expect(relativePaths).not.toContain("modules/Billing/build/Service.ts");
        });

        test("excludes *.test.ts and *.spec.ts files", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Foo/Service.ts"), "export class Service {}");
            await writeFixtureFile(joinPath(tempBasePath, "modules/Foo/Service.test.ts"), "");
            await writeFixtureFile(joinPath(tempBasePath, "modules/Foo/Service.spec.ts"), "");

            const discoverer = new SourceFileDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);
            const relativePaths = discovered.map((file) => file.relativePath);

            expect(relativePaths).toEqual(["modules/Foo/Service.ts"]);
        });

        test("returns an empty array when no modules/ or shared/ directories exist", async () => {
            const discoverer = new SourceFileDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);

            expect(discovered).toEqual([]);
        });
    });
});
