import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { SourceFileDiscoverer } from "#voltis/modules/Container/MapCompilation/SourceFileDiscoverer";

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

        // Browser code imports stylesheets, components and the browser's
        // own APIs. Every exported class the scan finds is imported into
        // the server's bundle, so a file found here would be bundled into
        // the server and loaded by it.
        test("excludes a module's resources/ folder and the shared one, where the application's browser code lives", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules/Calendar/CalendarModule.ts"), "export class CalendarModule {}");
            await writeFixtureFile(joinPath(tempBasePath, "modules/Calendar/resources/main.ts"), "export class Widget {}");
            await writeFixtureFile(joinPath(tempBasePath, "modules/Calendar/resources/pages/store.ts"), "export class Store {}");
            await writeFixtureFile(joinPath(tempBasePath, "shared/resources/main.ts"), "export class AppShell {}");
            await writeFixtureFile(joinPath(tempBasePath, "shared/resources/client/api.ts"), "export class Api {}");

            const discoverer = new SourceFileDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);
            const relativePaths = discovered.map((file) => file.relativePath);

            expect(relativePaths).toEqual(["modules/Calendar/CalendarModule.ts"]);
        });

        // The exclusion is the lowercase folder directly inside a module.
        // `Interface/Resources/` holds the module's response transformers,
        // which are server classes the container must find.
        test("still discovers a module's Interface/Resources/ folder, and a resources/ folder deeper inside a module", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Calendar/Interface/Resources/EventResource.ts"),
                "export class EventResource {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Calendar/Infrastructure/resources/Exporter.ts"),
                "export class Exporter {}"
            );
            await writeFixtureFile(joinPath(tempBasePath, "shared/Interface/Resources/PageResource.ts"), "export class PageResource {}");

            const discoverer = new SourceFileDiscoverer();
            const discovered = await discoverer.discover(tempBasePath);
            const relativePaths = discovered.map((file) => file.relativePath).sort();

            expect(relativePaths).toEqual([
                "modules/Calendar/Infrastructure/resources/Exporter.ts",
                "modules/Calendar/Interface/Resources/EventResource.ts",
                "shared/Interface/Resources/PageResource.ts",
            ]);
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
