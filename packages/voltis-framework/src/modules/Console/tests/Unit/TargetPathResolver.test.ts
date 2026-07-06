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

describe("TargetPathResolver", () => {
    describe("target path building", () => {
        test("moduleInterfacePath places an artefact under modules/<Module>/Interface/<Kind>/", () => {
            const resolver = new TargetPathResolver("/srv/app");

            expect(resolver.moduleInterfacePath("Billing", "Commands", "SendEmailsCommand.ts"))
                .toBe("/srv/app/modules/Billing/Interface/Commands/SendEmailsCommand.ts");
            expect(resolver.moduleInterfacePath("Billing", "Controllers", "InvoiceController.ts"))
                .toBe("/srv/app/modules/Billing/Interface/Controllers/InvoiceController.ts");
            expect(resolver.moduleInterfacePath("Billing", "Middleware", "AuditMiddleware.ts"))
                .toBe("/srv/app/modules/Billing/Interface/Middleware/AuditMiddleware.ts");
            expect(resolver.moduleInterfacePath("Billing", "Requests", "CreateInvoiceRequest.ts"))
                .toBe("/srv/app/modules/Billing/Interface/Requests/CreateInvoiceRequest.ts");
        });

        test("a traversal in the module name is refused — the containment belt holds even if upstream validation loosens", () => {
            const resolver = new TargetPathResolver(tempBasePath);

            expect(() => resolver.moduleInterfacePath("../../outside", "Commands", "EvilCommand.ts"))
                .toThrow(GeneratorPathEscapeError);
        });

        test("a traversal in the file name is refused on both the module and shared paths", () => {
            const resolver = new TargetPathResolver(tempBasePath);

            expect(() => resolver.moduleInterfacePath("Billing", "Commands", "../../../../escape.ts"))
                .toThrow(GeneratorPathEscapeError);
            expect(() => resolver.sharedInterfacePath("Commands", "../../../../escape.ts"))
                .toThrow(GeneratorPathEscapeError);
        });

        test("a sibling directory sharing the branch's name as a prefix is refused — the check is separator-aware", () => {
            // '<root>/modules-evil' starts with '<root>/modules' as a
            // plain string but is NOT inside it; the trailing-separator
            // comparison must catch exactly this.
            const resolver = new TargetPathResolver(tempBasePath);

            expect(() => resolver.moduleInterfacePath("../modules-evil", "Commands", "EvilCommand.ts"))
                .toThrow(GeneratorPathEscapeError);
        });

        test("sharedInterfacePath places an artefact under shared/Interface/<Kind>/", () => {
            const resolver = new TargetPathResolver("/srv/app");

            expect(resolver.sharedInterfacePath("Commands", "AuditLogCommand.ts"))
                .toBe("/srv/app/shared/Interface/Commands/AuditLogCommand.ts");
        });

        test("relativeToBase turns an absolute target back into an app-relative path for output lines", () => {
            const resolver = new TargetPathResolver("/srv/app");
            const absoluteTarget = resolver.moduleInterfacePath("Billing", "Commands", "SendEmailsCommand.ts");

            expect(resolver.relativeToBase(absoluteTarget))
                .toBe("modules/Billing/Interface/Commands/SendEmailsCommand.ts");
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
