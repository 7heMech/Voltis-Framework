import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { CommandSourceDiscoverer } from "#voltis/modules/Console/Manifest/CommandSourceDiscoverer";

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

describe("CommandSourceDiscoverer", () => {
    let tempBasePath: string;

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-command-manifest-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("discover — scan roots", () => {
        test("finds command files under both modules/<Module>/Interface/Commands/ and shared/Interface/Commands/", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts"),
                "export class SyncInvoicesCommand {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "shared/Interface/Commands/CleanupCommand.ts"),
                "export class CleanupCommand {}"
            );

            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);
            const relativePaths = discovered.map((file) => file.relativePath);

            expect(relativePaths).toEqual([
                "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts",
                "shared/Interface/Commands/CleanupCommand.ts",
            ]);

            for (const discoveredFile of discovered)
            {
                expect(discoveredFile.absolutePath).toBe(joinPath(tempBasePath, discoveredFile.relativePath));
            }
        });

        test("finds command files nested in subdirectories of an Interface/Commands/ root", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/Reports/SendReportCommand.ts"),
                "export class SendReportCommand {}"
            );

            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);

            expect(discovered.map((file) => file.relativePath)).toEqual([
                "modules/Billing/Interface/Commands/Reports/SendReportCommand.ts",
            ]);
        });

        test("returns results sorted by relative path so manifest compilation is deterministic", async () => {
            // Created deliberately out of lexicographic order.
            await writeFixtureFile(
                joinPath(tempBasePath, "shared/Interface/Commands/MaintenanceCommand.ts"),
                "export class MaintenanceCommand {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts"),
                "export class SyncInvoicesCommand {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Audit/Interface/Commands/PruneAuditLogCommand.ts"),
                "export class PruneAuditLogCommand {}"
            );

            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);

            expect(discovered.map((file) => file.relativePath)).toEqual([
                "modules/Audit/Interface/Commands/PruneAuditLogCommand.ts",
                "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts",
                "shared/Interface/Commands/MaintenanceCommand.ts",
            ]);
        });
    });

    describe("discover — files outside the command roots are invisible", () => {
        test("ignores module source outside Interface/Commands/, including the application layer's Actions and an older app's Application/Commands", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts"),
                "export class SyncInvoicesCommand {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Domain/Entities/Invoice.ts"),
                "export class Invoice {}"
            );

            // An application-layer action is a state change a handler carries
            // out, not a CLI entry point, so the scan roots never pick it up —
            // under Application/Actions/, or under the Application/Commands/ an
            // older app still has, whose classes are named like CLI commands.
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Application/Actions/CreateInvoice/CreateInvoiceAction.ts"),
                "export class CreateInvoiceAction {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Application/Commands/CreateInvoice/CreateInvoiceCommand.ts"),
                "export class CreateInvoiceCommand {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Controllers/InvoiceController.ts"),
                "export class InvoiceController {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "shared/Domain/Entity.ts"),
                "export class Entity {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "Interface/Commands/RootCommand.ts"),
                "export class RootCommand {}"
            );

            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);

            expect(discovered.map((file) => file.relativePath)).toEqual([
                "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts",
            ]);
        });

        test("returns an empty list for an app with no modules/ or shared/ directories", async () => {
            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);

            expect(discovered).toEqual([]);
        });

        test("discovers shared commands when only the shared/ root exists", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "shared/Interface/Commands/CleanupCommand.ts"),
                "export class CleanupCommand {}"
            );

            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);

            expect(discovered.map((file) => file.relativePath)).toEqual([
                "shared/Interface/Commands/CleanupCommand.ts",
            ]);
        });
    });

    describe("discover — exclusion patterns (same discipline as the container's SourceFileDiscoverer)", () => {
        test("excludes *.test.ts and *.spec.ts files sitting inside a command directory", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts"),
                "export class SyncInvoicesCommand {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/SyncInvoicesCommand.test.ts"),
                ""
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/SyncInvoicesCommand.spec.ts"),
                ""
            );

            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);

            expect(discovered.map((file) => file.relativePath)).toEqual([
                "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts",
            ]);
        });

        test("excludes files under tests/, dist/, build/ and node_modules/ directories inside a command root", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts"),
                "export class SyncInvoicesCommand {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/tests/CommandTestHelper.ts"),
                ""
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/dist/OldCommand.ts"),
                ""
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/build/BuiltCommand.ts"),
                ""
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/node_modules/pkg/VendoredCommand.ts"),
                ""
            );

            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);

            expect(discovered.map((file) => file.relativePath)).toEqual([
                "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts",
            ]);
        });

        test("ignores non-TypeScript files inside a command directory", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts"),
                "export class SyncInvoicesCommand {}"
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Billing/Interface/Commands/README.md"),
                "# Commands"
            );

            const discovered = await new CommandSourceDiscoverer().discover(tempBasePath);

            expect(discovered.map((file) => file.relativePath)).toEqual([
                "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts",
            ]);
        });
    });
});
