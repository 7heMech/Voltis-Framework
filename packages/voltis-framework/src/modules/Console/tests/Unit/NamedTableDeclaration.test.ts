import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { NamedTableDeclaration } from "@voltis/modules/Console/Generators/NamedTableDeclaration";
import type { ParsedArgumentValue } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";

let tempBasePath: string;

beforeEach(async () => {
    tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-named-table-"));
});

afterEach(async () => {
    await rm(tempBasePath, { recursive: true, force: true });
});

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/** Declares `fileName` in a module's `Schema/`, or the shared tree's for `null`, the way `create:table` writes it. */
async function declareTable(fileName: string, moduleName: string | null): Promise<void>
{
    const treeRoot = moduleName === null ? ["shared"] : ["modules", moduleName];

    await writeFixtureFile(
        joinPath(tempBasePath, ...treeRoot, "Infrastructure", "Persistence", "Schema", `${fileName}.ts`),
        "export const declared = true;\n"
    );
}

/** The refusal of a `--table` value that names no table, beside the offending value. */
function namesNoTableMessage(echoedValue: string): string
{
    return (
        `Cannot derive a class name from '${echoedValue}'. ` +
        "--table takes the name of one table as create:table was given it: letters, digits, dashes or underscores, " +
        "starting with a letter, and more than the word 'table' itself (e.g. --table=tags or --table=calendar-events)."
    );
}

describe("NamedTableDeclaration", () => {
    describe("the names a --table value gives the declaration", () => {
        test.each([
            ["calendar-events", "CalendarEventsTable", "CalendarEvents", "calendarEvents", "calendar_events"],
            ["calendar_events", "CalendarEventsTable", "CalendarEvents", "calendarEvents", "calendar_events"],
            ["calendar events", "CalendarEventsTable", "CalendarEvents", "calendarEvents", "calendar_events"],
            ["HTTPLog", "HTTPLogTable", "HTTPLog", "httpLog", "http_log"],
            ["http-log", "HttpLogTable", "HttpLog", "httpLog", "http_log"],
            ["UsersTable", "UsersTable", "Users", "users", "users"],
        ])(
            "%j names the file %s, the table %s as that file carries it, the export %s and the SQL name %s — create:table's own naming",
            (rawTableName, fileName, bareName, exportName, sqlName) => {
                const declaration = NamedTableDeclaration.fromTableOption(rawTableName);

                expect(declaration.fileName).toBe(fileName);
                expect(declaration.bareName).toBe(bareName);
                expect(declaration.exportName).toBe(exportName);
                expect(declaration.sqlName).toBe(sqlName);
            }
        );
    });

    describe("values it refuses", () => {
        test.each([
            ["class", "class"],
            ["Timestamps", "timestamps"],
            ["id-primary-key", "idPrimaryKey"],
            ["NULL", "null"],
        ])(
            "%j is refused, since create:table would refuse the declaration's export %j — and the message says so",
            (rawTableName, refusedExportName) => {
                expect(() => NamedTableDeclaration.fromTableOption(rawTableName)).toThrow(InvalidGeneratorNameError);
                expect(() => NamedTableDeclaration.fromTableOption(rawTableName)).toThrow(
                    `Cannot derive a class name from '${rawTableName}'. ` +
                    `--table '${rawTableName}' names a table create:table would refuse: its declaration would export ` +
                    `'${refusedExportName}', a reserved word or an identifier its file imports.`
                );
            }
        );

        test.each(["", "2fast", "--", "table", "Table"])(
            "%j names no table: refused as --table's, with the shared name rule's own refusal as its cause",
            (rawTableName) => {
                let refusal: unknown = null;

                try
                {
                    NamedTableDeclaration.fromTableOption(rawTableName);
                }
                catch (error)
                {
                    refusal = error;
                }

                expect(refusal).toBeInstanceOf(InvalidGeneratorNameError);
                expect((refusal as InvalidGeneratorNameError).message).toBe(namesNoTableMessage(rawTableName));
                expect((refusal as InvalidGeneratorNameError).cause).toBeInstanceOf(InvalidGeneratorNameError);
            }
        );

        test.each([
            [true, "true"],
            [false, "false"],
            [["tags", "users"], "tags,users"],
        ] as ReadonlyArray<readonly [ParsedArgumentValue, string]>)(
            "a value that is not one string (%j) is refused with the same guidance, never stringified into a name",
            (tableValue, echoedValue) => {
                expect(() => NamedTableDeclaration.fromTableOption(tableValue)).toThrow(namesNoTableMessage(echoedValue));
            }
        );
    });

    describe("the tree the declaration is imported from", () => {
        test("a module that declares the table imports its own declaration", async () => {
            await declareTable("TagsTable", "Billing");
            const declaration = NamedTableDeclaration.fromTableOption("tags");

            expect(declaration.declaringTreeFor(tempBasePath, "Billing")).toBe("Billing");
            expect(declaration.importPathFrom("Billing")).toBe("@modules/Billing/Infrastructure/Persistence/Schema/TagsTable");
        });

        test("a module imports the shared tree's declaration when only the shared tree declares the table — never a second one of its own", async () => {
            await declareTable("AuditLogTable", null);
            const declaration = NamedTableDeclaration.fromTableOption("audit-log");

            expect(declaration.declaringTreeFor(tempBasePath, "Billing")).toBeNull();
            expect(declaration.importPathFrom(null)).toBe("@shared/Infrastructure/Persistence/Schema/AuditLogTable");
        });

        test("when both declare the table, the module's own declaration wins", async () => {
            await declareTable("TagsTable", "Billing");
            await declareTable("TagsTable", null);

            expect(NamedTableDeclaration.fromTableOption("tags").declaringTreeFor(tempBasePath, "Billing")).toBe("Billing");
        });

        test("when neither declares it, the target module is where create:table would write it", () => {
            expect(NamedTableDeclaration.fromTableOption("tags").declaringTreeFor(tempBasePath, "Billing")).toBe("Billing");
        });

        test("a shared target never imports from a module, even one that declares the table", async () => {
            await declareTable("TagsTable", "Billing");

            expect(NamedTableDeclaration.fromTableOption("tags").declaringTreeFor(tempBasePath, null)).toBeNull();
        });

        test("another module's declaration is not the target's, and is never imported in its place", async () => {
            await declareTable("TagsTable", "Crm");

            expect(NamedTableDeclaration.fromTableOption("tags").declaringTreeFor(tempBasePath, "Billing")).toBe("Billing");
            expect(NamedTableDeclaration.fromTableOption("tags").existsIn(tempBasePath, "Billing")).toBe(false);
        });

        test("existsIn reads the declaration's own file: the module's or the shared tree's Schema/", async () => {
            await declareTable("TagsTable", null);
            const declaration = NamedTableDeclaration.fromTableOption("tags");

            expect(declaration.existsIn(tempBasePath, null)).toBe(true);
            expect(declaration.existsIn(tempBasePath, "Billing")).toBe(false);
        });
    });

    describe("a --table value cased differently from the declaration's file", () => {
        // create:table's naming keeps a value's casing after each word's
        // first letter, so --table=POSTS names POSTSTable.ts and never
        // PostsTable.ts. The temp directories here sit on the machine's own
        // disk, which on macOS matches names case-insensitively by default:
        // there, a lookup by path would find PostsTable.ts for POSTSTable.ts,
        // and the import written from it would fail on a case-sensitive disk.
        test.each([
            ["POSTS", "POSTSTable", "PostsTable"],
            ["calendarevents", "CalendareventsTable", "CalendarEventsTable"],
            ["posts", "PostsTable", "POSTSTable"],
        ])(
            "%j names %s, and a declaration on disk as %s is missing from both the module's Schema/ and the shared tree's",
            async (rawTableName, namedFileName, declaredFileName) => {
                await declareTable(declaredFileName, "Billing");
                await declareTable(declaredFileName, null);
                const declaration = NamedTableDeclaration.fromTableOption(rawTableName);

                expect(declaration.fileName).toBe(namedFileName);
                expect(declaration.existsIn(tempBasePath, "Billing")).toBe(false);
                expect(declaration.existsIn(tempBasePath, null)).toBe(false);
            }
        );

        test("a value differing from the file only in a word's first letter names that very file, which is found", async () => {
            await declareTable("PostsTable", "Billing");

            expect(NamedTableDeclaration.fromTableOption("posts").existsIn(tempBasePath, "Billing")).toBe(true);
            expect(NamedTableDeclaration.fromTableOption("Posts").existsIn(tempBasePath, "Billing")).toBe(true);
        });

        test("a table only the shared tree declares, on disk under another casing, is not imported from there: the module is the declaring tree", async () => {
            await declareTable("PostsTable", null);
            const declaration = NamedTableDeclaration.fromTableOption("POSTS");

            expect(declaration.declaringTreeFor(tempBasePath, "Billing")).toBe("Billing");
            expect(declaration.importPathFrom("Billing")).toBe("@modules/Billing/Infrastructure/Persistence/Schema/POSTSTable");
            expect(declaration.createTableCommandFor("Billing")).toBe("bun voltis create:table POSTS -m Billing");
        });

        test("a module holding the table under another casing does not shadow the shared tree's declaration of the very name: the shared tree is the declaring tree", async () => {
            await declareTable("PostsTable", "Billing");
            await declareTable("POSTSTable", null);
            const declaration = NamedTableDeclaration.fromTableOption("POSTS");

            expect(declaration.declaringTreeFor(tempBasePath, "Billing")).toBeNull();
            expect(declaration.existsIn(tempBasePath, null)).toBe(true);
            expect(declaration.importPathFrom(null)).toBe("@shared/Infrastructure/Persistence/Schema/POSTSTable");
        });
    });

    describe("the create:table command for a missing declaration", () => {
        test("names the table as its file carries it, so the command writes that very file", () => {
            expect(NamedTableDeclaration.fromTableOption("calendar events").createTableCommandFor("Billing")).toBe(
                "bun voltis create:table CalendarEvents -m Billing"
            );
            expect(NamedTableDeclaration.fromTableOption("HTTPLog").createTableCommandFor("Billing")).toBe(
                "bun voltis create:table HTTPLog -m Billing"
            );
        });

        test("targets the shared tree with --shared", () => {
            expect(NamedTableDeclaration.fromTableOption("audit-log").createTableCommandFor(null)).toBe(
                "bun voltis create:table AuditLog --shared"
            );
        });

        test.each([
            ["My Billing", "-m 'My Billing'"],
            ["O'Brien", "-m 'O'\\''Brien'"],
            ["Bil;ling", "-m 'Bil;ling'"],
            ["Billing-2_v.1", "-m Billing-2_v.1"],
        ])(
            "the module %j is printed as one shell word (%s)",
            (moduleName, printedModuleArgument) => {
                // The command is printed to be pasted into a shell, so a module
                // name beyond letters, digits, dots, dashes and underscores is
                // single-quoted, a quote inside closing and reopening it.
                expect(NamedTableDeclaration.fromTableOption("tags").createTableCommandFor(moduleName)).toBe(
                    `bun voltis create:table Tags ${printedModuleArgument}`
                );
            }
        );
    });
});
