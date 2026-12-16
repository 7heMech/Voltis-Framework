import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename as basenamePath, dirname as dirnamePath, join as joinPath } from "node:path";

import { GeneratorPathEscapeError } from "#voltis/modules/Console/Errors/GeneratorPathEscapeError";
import { NotAVoltisAppRootError } from "#voltis/modules/Console/Errors/NotAVoltisAppRootError";
import { TargetPathResolver } from "#voltis/modules/Console/Generators/TargetPathResolver";
import { TemporaryDiskCasing } from "#voltis/modules/Testing/Internal/Fixtures/TemporaryDiskCasing";

// Only a disk that matches names case-insensitively, as macOS's does by
// default, shows the hazard a case-sensitive existence check guards
// against through the filesystem's own lookup; the cases over a modelled
// lookup show it on a disk of either kind.
const caseInsensitiveDiskTest = test.skipIf(TemporaryDiskCasing.matchesNamesCaseInsensitively() === false);

// Two files whose names differ only in case can sit side by side on a case-sensitive disk only.
const caseSensitiveDiskTest = test.skipIf(TemporaryDiskCasing.matchesNamesCaseInsensitively());

// Permission bits do not stop the superuser from listing a directory.
const unprivilegedTest = test.skipIf(process.getuid?.() === 0);

/**
 * One file name in two Unicode spellings that look identical on
 * screen: U+00E9 precomposed, and "e" followed by U+0301 combining.
 */
const PRECOMPOSED_FILE_NAME = "Caf\u00E9Table.ts";
const DECOMPOSED_FILE_NAME = "Cafe\u0301Table.ts";

/** A file name as a disk that ignores case and Unicode normalisation compares it. */
function foldFileName(fileName: string): string
{
    return fileName.normalize("NFC").toLowerCase();
}

/**
 * A lookup that matches names as macOS's disk does by default, without
 * regard to case or Unicode normalisation, over the real directory the
 * path names: it finds the path when that directory lists an entry
 * whose name folds to the asked name's, and the filesystem finds that
 * entry. Handed to the resolver, it models such a disk on any disk, a
 * case-sensitive one included, so the listing's exact comparison is
 * what a case observes.
 */
function lookUpIgnoringCaseAndNormalisation(absolutePath: string): boolean
{
    const directoryPath = dirnamePath(absolutePath);

    if (existsSync(directoryPath) === false || statSync(directoryPath).isDirectory() === false)
    {
        return false;
    }

    const askedName = foldFileName(basenamePath(absolutePath));

    return readdirSync(directoryPath).some(
        (entryName) => foldFileName(entryName) === askedName && existsSync(joinPath(directoryPath, entryName))
    );
}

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

/** A module's `Schema/` directory, or `fileName` inside it, under the temp app root. */
function schemaPath(fileName?: string): string
{
    const schemaDirectory = joinPath(tempBasePath, "modules", "Billing", "Infrastructure", "Persistence", "Schema");

    return fileName === undefined ? schemaDirectory : joinPath(schemaDirectory, fileName);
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

    describe("existsCaseSensitively — a file found under exactly the name given", () => {
        test("a file that exists under exactly the name given is found", async () => {
            await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

            expect(new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath("PostsTable.ts"))).toBe(true);
        });

        test.each(["POSTSTable.ts", "postsTable.ts", "Poststable.ts", "PostsTable.TS"])(
            "a name cased differently from the file (%j for PostsTable.ts) is missing, extension included",
            async (askedFileName) => {
                await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

                expect(new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath(askedFileName))).toBe(false);
            }
        );

        caseInsensitiveDiskTest(
            "on a disk that matches names case-insensitively, the filesystem's own lookup finds the file under another casing, and the name is still missing",
            async () => {
                // The disk this case runs on is the hazard itself: a lookup by
                // path answers present for POSTSTable.ts, and an import written
                // from that answer fails on a case-sensitive disk.
                await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

                expect(existsSync(schemaPath("POSTSTable.ts"))).toBe(true);
                expect(new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath("POSTSTable.ts"))).toBe(false);
            }
        );

        test("a name whose directory does not exist is missing, and nothing throws", () => {
            expect(new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath("PostsTable.ts"))).toBe(false);
        });

        test("a name whose directory is a file is missing, and nothing throws", async () => {
            await writeFixtureFile(schemaPath(), "not a directory\n");

            expect(new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath("PostsTable.ts"))).toBe(false);
        });

        test("a link under exactly the name, to a file that exists, is found", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "elsewhere", "PostsTable.ts"), "export const posts = true;\n");
            await mkdir(schemaPath(), { recursive: true });
            await symlink(joinPath(tempBasePath, "elsewhere", "PostsTable.ts"), schemaPath("PostsTable.ts"));

            expect(new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath("PostsTable.ts"))).toBe(true);
        });

        test("a dangling link under exactly the name is missing, as the filesystem answers, though its directory lists it", async () => {
            await mkdir(schemaPath(), { recursive: true });
            await symlink(joinPath(tempBasePath, "nowhere", "PostsTable.ts"), schemaPath("PostsTable.ts"));

            expect(new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath("PostsTable.ts"))).toBe(false);
        });

        test("a name differing from the file only in its Unicode normalisation is missing, and the stored form is found", async () => {
            // A disk that matches names without regard to normalisation, as
            // macOS's does, finds either spelling for the other.
            expect(PRECOMPOSED_FILE_NAME.length).toBe(DECOMPOSED_FILE_NAME.length - 1);
            expect(PRECOMPOSED_FILE_NAME.normalize("NFD")).toBe(DECOMPOSED_FILE_NAME);

            await writeFixtureFile(schemaPath(PRECOMPOSED_FILE_NAME), "export const cafe = true;\n");
            const resolver = new TargetPathResolver(tempBasePath);

            expect(resolver.existsCaseSensitively(schemaPath(PRECOMPOSED_FILE_NAME))).toBe(true);
            expect(resolver.existsCaseSensitively(schemaPath(DECOMPOSED_FILE_NAME))).toBe(false);
        });

        test("a name longer than a file name may be is missing, and nothing throws", async () => {
            await mkdir(schemaPath(), { recursive: true });

            expect(new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath(`${"A".repeat(300)}Table.ts`))).toBe(false);
        });

        unprivilegedTest(
            "a directory that can be searched but not listed throws the filesystem's own error, naming the directory — it never reads as missing",
            async () => {
                await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");
                await chmod(schemaPath(), 0o100);
                let listingError: unknown = null;

                try
                {
                    new TargetPathResolver(tempBasePath).existsCaseSensitively(schemaPath("PostsTable.ts"));
                }
                catch (error)
                {
                    listingError = error;
                }
                finally
                {
                    await chmod(schemaPath(), 0o700);
                }

                expect(listingError).toBeInstanceOf(Error);
                expect((listingError as { code?: unknown }).code).toBe("EACCES");
                expect((listingError as Error).message).toContain(`permission denied, scandir '${schemaPath()}'`);
            }
        );

        test("the lookup it is given answers first, for the path itself: a file that lookup does not find is missing, though its directory lists it", async () => {
            await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");
            const askedPaths: string[] = [];
            const resolver = new TargetPathResolver(tempBasePath, {
                pathExists: function(absolutePath: string): boolean
                {
                    askedPaths.push(absolutePath);

                    return false;
                },
            });

            expect(resolver.existsCaseSensitively(schemaPath("PostsTable.ts"))).toBe(false);
            expect(askedPaths).toEqual([schemaPath("PostsTable.ts")]);
        });

        describe("over a lookup modelled on macOS's, which ignores case and Unicode normalisation — so these hold on a disk of either kind", () => {
            function resolverOverThatLookup(): TargetPathResolver
            {
                return new TargetPathResolver(tempBasePath, { pathExists: lookUpIgnoringCaseAndNormalisation });
            }

            test("the file's exact name is found", async () => {
                await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

                expect(resolverOverThatLookup().existsCaseSensitively(schemaPath("PostsTable.ts"))).toBe(true);
            });

            test.each(["POSTSTable.ts", "postsTable.ts", "Poststable.ts", "PostsTable.TS"])(
                "the lookup finds PostsTable.ts for %j, and the name is still missing: the listing's exact comparison decides",
                async (askedFileName) => {
                    await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

                    expect(lookUpIgnoringCaseAndNormalisation(schemaPath(askedFileName))).toBe(true);
                    expect(resolverOverThatLookup().existsCaseSensitively(schemaPath(askedFileName))).toBe(false);
                }
            );

            test("the lookup finds a name differing from the file only in its Unicode normalisation, and the name is still missing", async () => {
                await writeFixtureFile(schemaPath(PRECOMPOSED_FILE_NAME), "export const cafe = true;\n");
                const resolver = resolverOverThatLookup();

                expect(lookUpIgnoringCaseAndNormalisation(schemaPath(DECOMPOSED_FILE_NAME))).toBe(true);
                expect(resolver.existsCaseSensitively(schemaPath(DECOMPOSED_FILE_NAME))).toBe(false);
                expect(resolver.existsCaseSensitively(schemaPath(PRECOMPOSED_FILE_NAME))).toBe(true);
            });
        });
    });

    describe("findCaseConflict — the file that holds a name under another casing", () => {
        test.each(["POSTSTable.ts", "postsTable.ts", "Poststable.ts", "PostsTable.TS"])(
            "PostsTable.ts is found for %j, which no file bears — by the listing, so on a disk of either kind",
            async (askedFileName) => {
                await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

                expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath(askedFileName))).toBe(schemaPath("PostsTable.ts"));
            }
        );

        test("a file under exactly the name given is no conflict", async () => {
            await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

            expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("PostsTable.ts"))).toBeNull();
        });

        test("a directory with no file differing from the name in case alone has no conflict, whatever else it lists", async () => {
            await writeFixtureFile(schemaPath("TagsTable.ts"), "export const tags = true;\n");
            await writeFixtureFile(schemaPath("PostsTables.ts"), "export const posts = true;\n");
            await writeFixtureFile(schemaPath("Posts_Table.ts"), "export const posts = true;\n");

            expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("PostsTable.ts"))).toBeNull();
        });

        test("a name differing from the file only in its Unicode normalisation is no conflict: only case is folded", async () => {
            await writeFixtureFile(schemaPath(PRECOMPOSED_FILE_NAME), "export const cafe = true;\n");

            expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath(DECOMPOSED_FILE_NAME))).toBeNull();
        });

        test("a dangling link under exactly the name is missing but is not the conflict with itself", async () => {
            await mkdir(schemaPath(), { recursive: true });
            await symlink(joinPath(tempBasePath, "nowhere", "PostsTable.ts"), schemaPath("PostsTable.ts"));

            expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("PostsTable.ts"))).toBeNull();
        });

        test("a name whose directory does not exist has no conflict, and nothing throws", () => {
            expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("PostsTable.ts"))).toBeNull();
        });

        test("a name whose directory is a file has no conflict, and nothing throws", async () => {
            await writeFixtureFile(schemaPath(), "not a directory\n");

            expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("PostsTable.ts"))).toBeNull();
        });

        test("a name whose directory sits below a file has no conflict, and nothing throws", async () => {
            await writeFixtureFile(joinPath(tempBasePath, "modules", "Billing"), "not a directory\n");

            expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("PostsTable.ts"))).toBeNull();
        });

        unprivilegedTest(
            "a directory that can be searched but not listed throws the filesystem's own error — it never reads as free of conflicts",
            async () => {
                await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");
                await chmod(schemaPath(), 0o100);
                let listingError: unknown = null;

                try
                {
                    new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("POSTSTable.ts"));
                }
                catch (error)
                {
                    listingError = error;
                }
                finally
                {
                    await chmod(schemaPath(), 0o700);
                }

                expect(listingError).toBeInstanceOf(Error);
                expect((listingError as { code?: unknown }).code).toBe("EACCES");
                expect((listingError as Error).message).toContain(`permission denied, scandir '${schemaPath()}'`);
            }
        );

        describe("over a lookup modelled on macOS's, which ignores case and Unicode normalisation — so these hold on a disk of either kind", () => {
            function resolverOverThatLookup(): TargetPathResolver
            {
                return new TargetPathResolver(tempBasePath, { pathExists: lookUpIgnoringCaseAndNormalisation });
            }

            test("the lookup finds PostsTable.ts for POSTSTable.ts, and the conflict is still reported: the listing's exact comparison decides", async () => {
                await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

                expect(lookUpIgnoringCaseAndNormalisation(schemaPath("POSTSTable.ts"))).toBe(true);
                expect(resolverOverThatLookup().findCaseConflict(schemaPath("POSTSTable.ts"))).toBe(schemaPath("PostsTable.ts"));
            });

            test("the file's exact name is no conflict", async () => {
                await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");

                expect(resolverOverThatLookup().findCaseConflict(schemaPath("PostsTable.ts"))).toBeNull();
            });

            test("a name differing from the file only in its Unicode normalisation is no conflict, though the lookup finds the file for it", async () => {
                await writeFixtureFile(schemaPath(PRECOMPOSED_FILE_NAME), "export const cafe = true;\n");

                expect(lookUpIgnoringCaseAndNormalisation(schemaPath(DECOMPOSED_FILE_NAME))).toBe(true);
                expect(resolverOverThatLookup().findCaseConflict(schemaPath(DECOMPOSED_FILE_NAME))).toBeNull();
            });
        });

        caseSensitiveDiskTest("two files differing only in case are told apart: each name is found under exactly itself, and neither is the other's conflict", async () => {
            await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");
            await writeFixtureFile(schemaPath("POSTSTable.ts"), "export const POSTS = true;\n");
            const resolver = new TargetPathResolver(tempBasePath);

            expect(resolver.findCaseConflict(schemaPath("PostsTable.ts"))).toBeNull();
            expect(resolver.findCaseConflict(schemaPath("POSTSTable.ts"))).toBeNull();
        });

        caseSensitiveDiskTest("a name that neither of two files bears is in conflict with one of them", async () => {
            await writeFixtureFile(schemaPath("PostsTable.ts"), "export const posts = true;\n");
            await writeFixtureFile(schemaPath("POSTSTable.ts"), "export const POSTS = true;\n");

            const conflict = new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("postsTable.ts"));

            expect([schemaPath("PostsTable.ts"), schemaPath("POSTSTable.ts")]).toContain(conflict as string);
        });

        caseSensitiveDiskTest("a dangling link under exactly the name does not hide the file that differs from it only in case", async () => {
            await writeFixtureFile(schemaPath("postsTable.ts"), "export const posts = true;\n");
            await symlink(joinPath(tempBasePath, "nowhere", "PostsTable.ts"), schemaPath("PostsTable.ts"));

            expect(new TargetPathResolver(tempBasePath).findCaseConflict(schemaPath("PostsTable.ts"))).toBe(schemaPath("postsTable.ts"));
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
