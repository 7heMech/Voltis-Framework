import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { GeneratorPathEscapeError } from "@voltis/modules/Console/Errors/GeneratorPathEscapeError";
import { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";
import { TargetPathResolver } from "@voltis/modules/Console/Generators/TargetPathResolver";

let tempBasePath: string;

beforeEach(async () => {
    tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-generators-"));
});

afterEach(async () => {
    await rm(tempBasePath, { recursive: true, force: true });
});

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/** The two markers `assertVoltisAppRoot` requires: package.json + bootstrap/App.ts. */
async function markAsVoltisAppRoot(basePath: string): Promise<void>
{
    await writeFixtureFile(joinPath(basePath, "package.json"), "{ \"name\": \"fixture-app\" }\n");
    await writeFixtureFile(joinPath(basePath, "bootstrap", "App.ts"), "export const app = true;\n");
}

async function assertVoltisAppRootExpectingError(basePath: string): Promise<NotAVoltisAppRootError>
{
    try
    {
        await new TargetPathResolver(basePath).assertVoltisAppRoot();
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(NotAVoltisAppRootError);

        return error as NotAVoltisAppRootError;
    }

    throw new Error("Expected assertVoltisAppRoot() to throw NotAVoltisAppRootError, but it resolved.");
}

function composePathExpectingEscapeError(composePath: () => string): GeneratorPathEscapeError
{
    try
    {
        composePath();
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(GeneratorPathEscapeError);

        return error as GeneratorPathEscapeError;
    }

    throw new Error("Expected the composed path to throw GeneratorPathEscapeError, but it resolved.");
}

describe("TargetPathResolver", () => {
    describe("target path building", () => {
        test("modulePath places an artefact under modules/<Module>/<directory…>/ for any layer", () => {
            const resolver = new TargetPathResolver("/srv/app");

            expect(resolver.modulePath("Billing", ["Interface", "Commands"], "SendEmailsCommand.ts"))
                .toBe("/srv/app/modules/Billing/Interface/Commands/SendEmailsCommand.ts");
            expect(resolver.modulePath("Billing", ["Interface", "Controllers"], "InvoiceController.ts"))
                .toBe("/srv/app/modules/Billing/Interface/Controllers/InvoiceController.ts");
            expect(resolver.modulePath("Billing", ["Interface", "Middleware"], "AuditMiddleware.ts"))
                .toBe("/srv/app/modules/Billing/Interface/Middleware/AuditMiddleware.ts");
            expect(resolver.modulePath("Billing", ["Interface", "Requests"], "CreateInvoiceRequest.ts"))
                .toBe("/srv/app/modules/Billing/Interface/Requests/CreateInvoiceRequest.ts");
            expect(resolver.modulePath("Billing", ["Infrastructure", "Persistence", "Schema"], "InvoicesTable.ts"))
                .toBe("/srv/app/modules/Billing/Infrastructure/Persistence/Schema/InvoicesTable.ts");
        });

        test("a traversal in the module name is refused — the containment belt holds even if upstream validation loosens", () => {
            const resolver = new TargetPathResolver(tempBasePath);

            expect(() => resolver.modulePath("../../outside", ["Interface", "Commands"], "EvilCommand.ts"))
                .toThrow(GeneratorPathEscapeError);
            expect(() => resolver.modulePath("Billing", ["..", "..", "outside"], "EvilCommand.ts"))
                .toThrow(GeneratorPathEscapeError);
        });

        test("a traversal in the file name is refused on both the module and shared paths", () => {
            const resolver = new TargetPathResolver(tempBasePath);

            expect(() => resolver.modulePath("Billing", ["Interface", "Commands"], "../../../../escape.ts"))
                .toThrow(GeneratorPathEscapeError);
            expect(() => resolver.sharedPath(["Interface", "Commands"], "../../../../escape.ts"))
                .toThrow(GeneratorPathEscapeError);
        });

        test("a sibling directory sharing the branch's name as a prefix is refused — the check is separator-aware", () => {
            // '<root>/modules-evil' starts with '<root>/modules' as a
            // plain string but is NOT inside it; the trailing-separator
            // comparison must catch exactly this.
            const resolver = new TargetPathResolver(tempBasePath);

            expect(() => resolver.modulePath("../modules-evil", ["Interface", "Commands"], "EvilCommand.ts"))
                .toThrow(GeneratorPathEscapeError);
        });

        test("sharedPath places an artefact under shared/<directory…>/ for any layer", () => {
            const resolver = new TargetPathResolver("/srv/app");

            expect(resolver.sharedPath(["Interface", "Commands"], "AuditLogCommand.ts"))
                .toBe("/srv/app/shared/Interface/Commands/AuditLogCommand.ts");
            expect(resolver.sharedPath(["Infrastructure", "Persistence", "Schema"], "AuditsTable.ts"))
                .toBe("/srv/app/shared/Infrastructure/Persistence/Schema/AuditsTable.ts");
        });

        test("a traversal in a directory segment is refused on the shared path — the shared/ branch is the containment root, not the app root", () => {
            // The segments are the generator's own targetDirectory(): the
            // framework's generators never traverse, but a custom
            // generator's can, and the belt must hold on the shared branch
            // exactly as it does on modules/.
            const resolver = new TargetPathResolver("/srv/app");

            const error = composePathExpectingEscapeError(
                () => resolver.sharedPath(["..", "..", "outside"], "EvilTable.ts")
            );

            expect(error.code).toBe("generator-path-escape");
            expect(error.message).toContain("Refusing to generate '/srv/outside/EvilTable.ts'");
            expect(error.message).toContain("it resolves outside '/srv/app/shared'");
        });

        test("relativeToBase turns an absolute target back into an app-relative path for output lines", () => {
            const resolver = new TargetPathResolver("/srv/app");
            const absoluteTarget = resolver.modulePath("Billing", ["Interface", "Commands"], "SendEmailsCommand.ts");

            expect(resolver.relativeToBase(absoluteTarget))
                .toBe("modules/Billing/Interface/Commands/SendEmailsCommand.ts");
        });

        test("relativeToBase over a shared schema target yields the shared/ path the table generator echoes", () => {
            const resolver = new TargetPathResolver("/srv/app");
            const absoluteTarget = resolver.sharedPath(["Infrastructure", "Persistence", "Schema"], "AuditsTable.ts");

            expect(resolver.relativeToBase(absoluteTarget))
                .toBe("shared/Infrastructure/Persistence/Schema/AuditsTable.ts");
        });
    });

    describe("assertVoltisAppRoot — the fail-loud app-root check", () => {
        test("resolves quietly when both package.json and bootstrap/App.ts exist", async () => {
            await markAsVoltisAppRoot(tempBasePath);

            await expect(new TargetPathResolver(tempBasePath).assertVoltisAppRoot()).resolves.toBeUndefined();
        });

        test("an empty directory throws NotAVoltisAppRootError naming the offending path", async () => {
            const error = await assertVoltisAppRootExpectingError(tempBasePath);

            expect(error.code).toBe("not-a-voltis-app-root");
            expect(error.message).toContain(tempBasePath);
            expect(error.message).toContain("does not look like a Voltis application root");
        });

        test("a package.json alone is not enough — a generic Node project is rejected", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "package.json"), "{ \"name\": \"not-voltis\" }\n");

            const error = await assertVoltisAppRootExpectingError(tempBasePath);

            expect(error.message).toContain("bootstrap/App.ts");
        });

        test("a bootstrap/App.ts alone is not enough — package.json must exist too", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "bootstrap", "App.ts"), "export const app = true;\n");

            const error = await assertVoltisAppRootExpectingError(tempBasePath);

            expect(error.message).toContain("package.json");
        });
    });

    describe("discoverModuleNames — the modules/ directory scan", () => {
        test("returns every directory under modules/, sorted alphabetically", async () => {
            await markAsVoltisAppRoot(tempBasePath);
            await mkdir(joinPath(tempBasePath, "modules", "Zeta"), { recursive: true });
            await mkdir(joinPath(tempBasePath, "modules", "Alpha"), { recursive: true });
            await mkdir(joinPath(tempBasePath, "modules", "Billing"), { recursive: true });

            const moduleNames = await new TargetPathResolver(tempBasePath).discoverModuleNames();

            expect(moduleNames).toEqual(["Alpha", "Billing", "Zeta"]);
        });

        test("plain files under modules/ are not modules — only directories count", async () => {
            await markAsVoltisAppRoot(tempBasePath);
            await mkdir(joinPath(tempBasePath, "modules", "Billing"), { recursive: true });
            await writeFixtureFile(joinPath(tempBasePath, "modules", "README.md"), "# not a module\n");

            const moduleNames = await new TargetPathResolver(tempBasePath).discoverModuleNames();

            expect(moduleNames).toEqual(["Billing"]);
        });

        test("an app with no modules/ directory yields an empty list rather than throwing", async () => {
            await markAsVoltisAppRoot(tempBasePath);

            const moduleNames = await new TargetPathResolver(tempBasePath).discoverModuleNames();

            expect(moduleNames).toEqual([]);
        });

        test("an empty modules/ directory yields an empty list", async () => {
            await markAsVoltisAppRoot(tempBasePath);
            await mkdir(joinPath(tempBasePath, "modules"), { recursive: true });

            const moduleNames = await new TargetPathResolver(tempBasePath).discoverModuleNames();

            expect(moduleNames).toEqual([]);
        });
    });
});
