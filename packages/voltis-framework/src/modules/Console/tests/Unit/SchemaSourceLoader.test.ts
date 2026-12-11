import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { SchemaFindingKind } from "#voltis/modules/Database/Schema/Registry/Types/SchemaFindingKind";
import { SchemaRegistry } from "#voltis/modules/Database/Schema/Registry/SchemaRegistry";
import { SchemaSourceLoader } from "#voltis/modules/Console/SchemaValidation/SchemaSourceLoader";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import type { DiscoveredSchemaSourceFile } from "#voltis/modules/Console/SchemaValidation/Types/DiscoveredSchemaSourceFile";
import type { RegisteredEnum } from "#voltis/modules/Database/Schema/Registry/Types/RegisteredEnum";
import type { RegisteredTable } from "#voltis/modules/Database/Schema/Registry/Types/RegisteredTable";
import type { SchemaFinding } from "#voltis/modules/Database/Schema/Registry/Types/SchemaFinding";
import type { SchemaSourceLoadReport } from "#voltis/modules/Console/SchemaValidation/Types/SchemaSourceLoadReport";

/**
 * The import step of `schema:validate`: each discovered file is
 * imported in the order given, what it exports is registered by class
 * identity, and a file that throws — or reads runtime state that only
 * a booted application answers — becomes a finding while the run
 * continues. The inputs are `DiscoveredSchemaSourceFile` entries built
 * by hand over the committed fixture tree, so every case states its
 * own input order; the discoverer's ordering is its own suite's.
 *
 * Bun caches a dynamically imported module per absolute path for the
 * life of the process, and a fixture module that once evaluated under
 * leaked global state would stay cached with that outcome — so every
 * framework global is reset before each case, and every dynamic case
 * owns a fresh temp root and a file name of its own.
 */

const IMPORT_NEEDS_APPLICATION_MESSAGE =
    "this file, or something it imports, needs a booted application — schema:validate runs bootless; " +
    "keep declarations free of config(), db() and facade calls at module scope";

const BILLING_SCHEMA_DIRECTORY = "modules/Billing/Infrastructure/Persistence/Schema";

const databaseMainPath = fileURLToPath(new URL("../../../Database/main.ts", import.meta.url));

const tempRootsToRemove: string[] = [];

beforeEach(() => {
    resetFrameworkGlobals();
});

afterEach(async () => {
    await Promise.all(tempRootsToRemove.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function fixturePath(scenario: string): string
{
    return fileURLToPath(new URL(`../fixtures/schema-validation/${scenario}`, import.meta.url));
}

async function createTemporaryRoot(): Promise<string>
{
    const root = await mkdtemp(joinPath(tmpdir(), "voltis-schema-validation-"));
    tempRootsToRemove.push(root);

    return root;
}

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/**
 * The entry the discoverer would build for `relativePath` under
 * `basePath`, attributed by its first segments.
 */
function discoveredFile(basePath: string, relativePath: string): DiscoveredSchemaSourceFile
{
    const segments = relativePath.split("/");
    const module = segments[0] === "modules" ? (segments[1] ?? "modules") : "shared";

    return {
        absolutePath: joinPath(basePath, relativePath),
        relativePath,
        source: { module, file: relativePath },
    };
}

function discoveredFilesOf(scenario: string, relativePaths: readonly string[]): readonly DiscoveredSchemaSourceFile[]
{
    const basePath = fixturePath(scenario);

    return relativePaths.map((relativePath) => discoveredFile(basePath, relativePath));
}

async function load(files: readonly DiscoveredSchemaSourceFile[]): Promise<SchemaSourceLoadReport>
{
    return new SchemaSourceLoader().load(files);
}

/**
 * A declaration importing the framework by absolute path: a temp root
 * has no tsconfig to map `#voltis/*`, and the import must resolve to
 * the SAME copy of the framework this suite runs against, or every
 * export would be reported as a foreign copy.
 */
function declarationSource(constName: string, tableName: string): string
{
    return `import { idPrimaryKey, table } from "${databaseMainPath}";\n\n` +
        `export const ${constName} = table("${tableName}", {\n    id: idPrimaryKey(),\n});\n`;
}

function tableNamed(report: SchemaSourceLoadReport, identityKey: string): RegisteredTable
{
    const matches = report.registry.tables().filter((table) => table.identityKey === identityKey);

    expect(matches).toHaveLength(1);

    const [entry] = matches;

    if (entry === undefined)
    {
        throw new Error(`unreachable: exactly one table '${identityKey}' was asserted above`);
    }

    return entry;
}

function singleEnum(report: SchemaSourceLoadReport): RegisteredEnum
{
    const enums = report.registry.enums();

    expect(enums).toHaveLength(1);

    const [entry] = enums;

    if (entry === undefined)
    {
        throw new Error("unreachable: exactly one enum was asserted above");
    }

    return entry;
}

/**
 * The typed capture for this suite: the loader never throws, so the
 * failure path is the finding it records for a file. Each case pins
 * the kind AND a phrase only that finding's site emits, so a finding
 * of the wrong kind or from the wrong site cannot pass.
 */
function findingFor(report: SchemaSourceLoadReport, relativePath: string, kind: SchemaFindingKind): SchemaFinding
{
    const matches = report.findings.filter((finding) => finding.source.file === relativePath);

    expect(matches).toHaveLength(1);

    const [finding] = matches;

    if (finding === undefined)
    {
        throw new Error(`unreachable: exactly one finding for '${relativePath}' was asserted above`);
    }

    expect(finding.kind).toBe(kind);

    return finding;
}

function siteLabelsOf(table: RegisteredTable): readonly string[]
{
    return table.sites.map((site) => `${site.source.file}#${site.exportName}`);
}

const validAppFiles = [
    "modules/Accounts/Infrastructure/Persistence/Schema/index.ts",
    "modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts",
    "modules/Billing/Infrastructure/Persistence/Schema/Archive/LedgerEntriesTable.ts",
    "modules/Billing/Infrastructure/Persistence/Schema/InvoicesTable.ts",
    "shared/Infrastructure/Persistence/Schema/PlanType.ts",
    "shared/Infrastructure/Persistence/Schema/TeamsTable.ts",
] as const;

const importFailedFiles = [
    `${BILLING_SCHEMA_DIRECTORY}/BareEnumTable.ts`,
    `${BILLING_SCHEMA_DIRECTORY}/BrokenTable.ts`,
    `${BILLING_SCHEMA_DIRECTORY}/ThrowsErrorTable.ts`,
    `${BILLING_SCHEMA_DIRECTORY}/ThrowsStringTable.ts`,
    `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`,
] as const;

const importNeedsApplicationFiles = [
    "modules/Reporting/Infrastructure/Persistence/Schema/ReadsConfigTable.ts",
    "modules/Reporting/Infrastructure/Persistence/Schema/ReadsEnvTable.ts",
    "modules/Reporting/Infrastructure/Persistence/Schema/ReadsFacadeTable.ts",
] as const;

describe("SchemaSourceLoader — registration over the valid app", () => {
    test("six files load in the order given, registering four tables and one enum type with no finding", async () => {
        const files = discoveredFilesOf("valid-app", validAppFiles);

        const report = await load(files);

        expect(report.loadedFiles).toEqual(files);
        expect(report.registry.tables().map((table) => table.identityKey)).toEqual(["users", "ledger_entries", "invoices", "teams"]);
        expect(report.registry.enums().map((enumEntry) => enumEntry.identityKey)).toEqual(["plan"]);
        expect(report.findings).toEqual([]);
    });

    test("a barrel re-export adds a second site to the one table and never a second table or reference", async () => {
        const report = await load(discoveredFilesOf("valid-app", validAppFiles));

        const users = tableNamed(report, "users");

        expect(users.references).toHaveLength(1);
        expect(siteLabelsOf(users)).toEqual([
            "modules/Accounts/Infrastructure/Persistence/Schema/index.ts#users",
            "modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts#users",
        ]);
        expect(users.sites.map((site) => site.source.module)).toEqual(["Accounts", "Accounts"]);
    });

    /**
     * One `enumType()` object reached three ways: through the `users`
     * table's `plan` column at each of the table's two export sites
     * (the barrel registers the table, and with it the column, again),
     * and as the standalone `planType` export. One definition object,
     * so one entry — the sites record every route to it.
     */
    test("an enum reached through a table column and exported standalone folds into one entry carrying a column site per table site and one export site", async () => {
        const report = await load(discoveredFilesOf("valid-app", validAppFiles));

        const plan = singleEnum(report);

        expect(plan.identityKey).toBe("plan");
        expect(plan.definition.values).toEqual(["free", "pro"]);
        expect(plan.sites).toEqual([
            {
                source: { module: "Accounts", file: "modules/Accounts/Infrastructure/Persistence/Schema/index.ts" },
                exportName: null,
                tableName: "users",
                propertyName: "plan",
            },
            {
                source: { module: "Accounts", file: "modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts" },
                exportName: null,
                tableName: "users",
                propertyName: "plan",
            },
            {
                source: { module: "shared", file: "shared/Infrastructure/Persistence/Schema/PlanType.ts" },
                exportName: "planType",
                tableName: null,
                propertyName: null,
            },
        ]);
    });

    test("every table registered from the valid app carries exactly one reference and the site of the file that exported it", async () => {
        const report = await load(discoveredFilesOf("valid-app", validAppFiles));

        expect(siteLabelsOf(tableNamed(report, "ledger_entries"))).toEqual([
            "modules/Billing/Infrastructure/Persistence/Schema/Archive/LedgerEntriesTable.ts#ledgerEntries",
        ]);
        expect(siteLabelsOf(tableNamed(report, "invoices"))).toEqual([
            "modules/Billing/Infrastructure/Persistence/Schema/InvoicesTable.ts#invoices",
        ]);
        expect(siteLabelsOf(tableNamed(report, "teams"))).toEqual([
            "shared/Infrastructure/Persistence/Schema/TeamsTable.ts#teams",
        ]);
        expect(tableNamed(report, "teams").sites[0]?.source.module).toBe("shared");
    });

    test("the registry handed back is a fresh SchemaRegistry per load — two loads never share one", async () => {
        const files = discoveredFilesOf("valid-app", validAppFiles);

        const first = await load(files);
        const second = await load(files);

        expect(first.registry).toBeInstanceOf(SchemaRegistry);
        expect(second.registry).not.toBe(first.registry);
        expect(second.registry.tables()).toHaveLength(4);
    });
});

describe("SchemaSourceLoader — order", () => {
    test("loadedFiles preserves the input order: the same entries handed in reverse come back reversed, and registration follows", async () => {
        const files = discoveredFilesOf("valid-app", validAppFiles);
        const reversed = [...files].reverse();

        const report = await load(reversed);

        expect(report.loadedFiles).toEqual(reversed);
        expect(report.loadedFiles.map((file) => file.relativePath)).toEqual([...validAppFiles].reverse());
        expect(report.registry.tables().map((table) => table.identityKey)).toEqual(["teams", "invoices", "ledger_entries", "users"]);
    });

    test("within one file the export names are registered in localeCompare order: 'legacyUsers' before 'users'", async () => {
        const report = await load(discoveredFilesOf("duplicate-table", [`${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`]));

        const users = tableNamed(report, "users");

        expect(users.references).toHaveLength(1);
        expect(siteLabelsOf(users)).toEqual([
            `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts#legacyUsers`,
            `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts#users`,
        ]);
        expect(report.findings).toEqual([]);
    });

    /**
     * A module namespace lists its keys in code-unit order, where
     * `Zebra` (Z is 0x5A) precedes `apple` (a is 0x61); localeCompare
     * puts `apple` first. Registration order following the latter is
     * what proves the sort is the loader's own.
     */
    test("the export-name sort is the loader's localeCompare, not the namespace's code-unit order — 'apple' registers before 'Zebra'", async () => {
        const root = await createTemporaryRoot();
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/SortedExportsTable.ts`;
        await writeFixtureFile(
            joinPath(root, relativePath),
            `import { idPrimaryKey, table } from "${databaseMainPath}";\n\n` +
            "export const Zebra = table(\"zebra\", { id: idPrimaryKey() });\n\n" +
            "export const apple = table(\"apple\", { id: idPrimaryKey() });\n"
        );

        const report = await load([discoveredFile(root, relativePath)]);

        expect(report.registry.tables().map((table) => table.identityKey)).toEqual(["apple", "zebra"]);
        expect(report.findings).toEqual([]);
    });

    test("two table() calls under one name in two files are two entries — the loader hands each declaration in as its own table", async () => {
        const report = await load(discoveredFilesOf("duplicate-table", [
            `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`,
            "modules/Crm/Infrastructure/Persistence/Schema/UsersTable.ts",
        ]));

        const entries = report.registry.tables();

        expect(entries.map((table) => table.identityKey)).toEqual(["users", "users"]);
        expect(entries[0]?.definition).not.toBe(entries[1]?.definition);
        expect(entries[1]?.sites.map((site) => site.source.module)).toEqual(["Crm"]);
        expect(report.findings).toEqual([]);
    });
});

describe("SchemaSourceLoader — export shapes", () => {
    test("a default-exported declaration registers under the export name 'default'", async () => {
        const report = await load(discoveredFilesOf("default-export-declaration", [
            "shared/Infrastructure/Persistence/Schema/AuditsTable.ts",
        ]));

        const audits = tableNamed(report, "audits");

        expect(audits.sites).toEqual([
            { source: { module: "shared", file: "shared/Infrastructure/Persistence/Schema/AuditsTable.ts" }, exportName: "default" },
        ]);
        expect(report.findings).toEqual([]);
    });

    test("exports that are neither a table reference nor an enum declaration are passed over without a finding — only 'things' registers", async () => {
        const report = await load(discoveredFilesOf("ignored-exports", [`${BILLING_SCHEMA_DIRECTORY}/ThingsTable.ts`]));

        expect(report.registry.tables().map((table) => table.identityKey)).toEqual(["things"]);
        expect(siteLabelsOf(tableNamed(report, "things"))).toEqual([`${BILLING_SCHEMA_DIRECTORY}/ThingsTable.ts#things`]);
        expect(report.registry.enums()).toEqual([]);
        expect(report.findings).toEqual([]);
        expect(report.loadedFiles).toHaveLength(1);
    });

    test("a table reference nested inside an exported object is not reached — the scan reads top-level exports only", async () => {
        const report = await load(discoveredFilesOf("ignored-exports", [`${BILLING_SCHEMA_DIRECTORY}/ThingsTable.ts`]));

        expect(report.registry.tables().some((table) => table.identityKey === "nested_things")).toBe(false);
    });

    test("an exported non-enum column definition is not an enum declaration and registers nothing", async () => {
        const report = await load(discoveredFilesOf("ignored-exports", [`${BILLING_SCHEMA_DIRECTORY}/ThingsTable.ts`]));

        expect(report.registry.enums()).toEqual([]);
    });
});

describe("SchemaSourceLoader — a table reference from a second copy of the framework", () => {
    test("an export with the whole duck-typed shape but not the framework's class is a foreign-copy finding named by its $name", async () => {
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/ImpostorTable.ts`;

        const report = await load(discoveredFilesOf("foreign-copy", [relativePath]));

        const finding = findingFor(report, relativePath, SchemaFindingKind.ForeignCopy);

        expect(finding.tableName).toBe("impostors");
        expect(finding.source).toEqual({ module: "Billing", file: relativePath });
        expect(finding.message).toBe(
            "the export 'impostor' looks like a table reference but was not built by this copy of the framework — " +
            "a second copy of voltis/database is installed; declarations from it cannot be validated"
        );
    });

    test("the foreign copy is reported and not registered, while the file itself counts as loaded", async () => {
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/ImpostorTable.ts`;

        const report = await load(discoveredFilesOf("foreign-copy", [relativePath]));

        expect(report.registry.tables()).toEqual([]);
        expect(report.registry.enums()).toEqual([]);
        expect(report.loadedFiles.map((file) => file.relativePath)).toEqual([relativePath]);
    });

    test("a null $definition or a non-array $columns is no table reference at all — 'hollow' and 'notQuite' raise nothing", async () => {
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/ImpostorTable.ts`;

        const report = await load(discoveredFilesOf("foreign-copy", [relativePath]));

        expect(report.findings).toHaveLength(1);
        expect(report.findings[0]?.message).toContain("'impostor'");
        expect(report.findings.some((finding) => finding.message.includes("'hollow'"))).toBe(false);
        expect(report.findings.some((finding) => finding.message.includes("'notQuite'"))).toBe(false);
    });
});

describe("SchemaSourceLoader — a file that throws while importing", () => {
    test("a declaration refused by table() is import-failed, named by the error's tableName, with the error's name and message", async () => {
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/BrokenTable.ts`;

        const report = await load(discoveredFilesOf("import-failed", importFailedFiles));

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportFailed);

        expect(finding.tableName).toBe("broken");
        expect(finding.message).toBe(
            "importing this file failed — SchemaDefinitionError: Invalid schema definition for table 'broken', column 'b': " +
            "properties 'a' and 'b' both map to the column 'dup'"
        );
    });

    test("a column builder refusal that fires before any table exists is import-failed with a null tableName", async () => {
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/BareEnumTable.ts`;

        const report = await load(discoveredFilesOf("import-failed", importFailedFiles));

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportFailed);

        expect(finding.tableName).toBeNull();
        expect(finding.message).toStartWith("importing this file failed — SchemaDefinitionError: ");
        expect(finding.message).toEndWith(": an enum needs at least one value");
    });

    test("a thrown Error subclass is described by its instance name, never its class name", async () => {
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/ThrowsErrorTable.ts`;

        const report = await load(discoveredFilesOf("import-failed", importFailedFiles));

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportFailed);

        expect(finding.tableName).toBeNull();
        expect(finding.message).toBe("importing this file failed — CustomFailure: the declaration threw while being imported");
        expect(finding.message).not.toContain("Custom:");
    });

    test("a thrown non-error is rendered through String() with no name prefix", async () => {
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/ThrowsStringTable.ts`;

        const report = await load(discoveredFilesOf("import-failed", importFailedFiles));

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportFailed);

        expect(finding.tableName).toBeNull();
        expect(finding.message).toBe("importing this file failed — not even an error");
    });

    test("the failed files are absent from loadedFiles while the valid sibling loads and registers — one failure never abandons the run", async () => {
        const report = await load(discoveredFilesOf("import-failed", importFailedFiles));

        expect(report.loadedFiles.map((file) => file.relativePath)).toEqual([`${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`]);
        expect(report.registry.tables().map((table) => table.identityKey)).toEqual(["users"]);
        expect(report.findings.every((finding) => finding.kind === SchemaFindingKind.ImportFailed)).toBe(true);
        expect(report.findings.map((finding) => finding.source.file)).toEqual([
            `${BILLING_SCHEMA_DIRECTORY}/BareEnumTable.ts`,
            `${BILLING_SCHEMA_DIRECTORY}/BrokenTable.ts`,
            `${BILLING_SCHEMA_DIRECTORY}/ThrowsErrorTable.ts`,
            `${BILLING_SCHEMA_DIRECTORY}/ThrowsStringTable.ts`,
        ]);
    });

    test("a thrown null is rendered as 'null' and the file is still a finding, not a loaded file", async () => {
        const root = await createTemporaryRoot();
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/ThrowsNullTable.ts`;
        await writeFixtureFile(joinPath(root, relativePath), "throw null;\n");

        const report = await load([discoveredFile(root, relativePath)]);

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportFailed);

        expect(finding.tableName).toBeNull();
        expect(finding.message).toBe("importing this file failed — null");
        expect(report.loadedFiles).toEqual([]);
    });

    test("a table name carrying a DEL byte reaches the finding raw in both tableName and message — the loader never sanitises", async () => {
        const root = await createTemporaryRoot();
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/ControlByteTable.ts`;
        const tableName = "bro\x7fken";
        await writeFixtureFile(
            joinPath(root, relativePath),
            `import { table, text } from "${databaseMainPath}";\n\n` +
            `export const broken = table(${JSON.stringify(tableName)}, {\n    a: text("dup"),\n    b: text("dup"),\n});\n`
        );

        const report = await load([discoveredFile(root, relativePath)]);

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportFailed);

        expect(tableName.charCodeAt(3)).toBe(0x7f);
        expect(finding.tableName).toBe(tableName);
        expect(finding.tableName?.charCodeAt(3)).toBe(0x7f);
        expect(finding.message).toContain(`for table '${tableName}'`);
        expect(finding.message).toContain("both map to the column 'dup'");
    });

    test("a finding's source is the discovered entry's own source object, control bytes in the module name included", async () => {
        const root = await createTemporaryRoot();
        const moduleName = "Bil\x1b[31ming";
        const relativePath = `modules/${moduleName}/Infrastructure/Persistence/Schema/ThrowsInEscapedModuleTable.ts`;
        await writeFixtureFile(joinPath(root, relativePath), "throw new Error(\"boom\");\n");
        const entry = discoveredFile(root, relativePath);

        const report = await load([entry]);

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportFailed);

        expect(moduleName.charCodeAt(3)).toBe(0x1b);
        expect(finding.source).toBe(entry.source);
        expect(finding.source.module).toBe(moduleName);
        expect(finding.message).toBe("importing this file failed — Error: boom");
    });
});

describe("SchemaSourceLoader — a file that needs a booted application", () => {
    test.each([
        ["a module-scope config() read", importNeedsApplicationFiles[0], ["finished bootstrapping", "ConfigNotBootstrappedError"]],
        ["a module-scope env() read", importNeedsApplicationFiles[1], ["config-loading phase", "EnvAccessError"]],
        ["a module-scope db() facade read", importNeedsApplicationFiles[2], ["was used before", "DB.*", "GlobalServiceNotBoundError"]],
    ])("%s is import-needs-application with a null tableName and the fixed message, and the underlying error text never leaks", async (_label, relativePath, leakedPhrases) => {
        const report = await load(discoveredFilesOf("import-needs-application", [relativePath]));

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportNeedsApplication);

        expect(finding.tableName).toBeNull();
        expect(finding.source).toEqual({ module: "Reporting", file: relativePath });
        expect(finding.message).toBe(IMPORT_NEEDS_APPLICATION_MESSAGE);

        for (const leakedPhrase of leakedPhrases)
        {
            expect(finding.message).not.toContain(leakedPhrase);
        }
    });

    test("none of the three files loads or registers anything, and each yields exactly one finding in input order", async () => {
        const report = await load(discoveredFilesOf("import-needs-application", importNeedsApplicationFiles));

        expect(report.loadedFiles).toEqual([]);
        expect(report.registry.tables()).toEqual([]);
        expect(report.registry.enums()).toEqual([]);
        expect(report.findings.map((finding) => finding.kind)).toEqual([
            SchemaFindingKind.ImportNeedsApplication,
            SchemaFindingKind.ImportNeedsApplication,
            SchemaFindingKind.ImportNeedsApplication,
        ]);
        expect(report.findings.map((finding) => finding.source.file)).toEqual([...importNeedsApplicationFiles]);
    });

    test("the bootless signature is matched by class: a plain Error carrying a bootless message is import-failed, not import-needs-application", async () => {
        const root = await createTemporaryRoot();
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/PlainErrorWithBootlessTextTable.ts`;
        await writeFixtureFile(
            joinPath(root, relativePath),
            "throw new Error(\"config() was called before the Config module finished bootstrapping.\");\n"
        );

        const report = await load([discoveredFile(root, relativePath)]);

        const finding = findingFor(report, relativePath, SchemaFindingKind.ImportFailed);

        expect(finding.message).toBe(
            "importing this file failed — Error: config() was called before the Config module finished bootstrapping."
        );
    });
});

describe("SchemaSourceLoader — empty input", () => {
    test("no files gives an empty report over a fresh, empty registry", async () => {
        const report = await load([]);

        expect(report.loadedFiles).toEqual([]);
        expect(report.findings).toEqual([]);
        expect(report.registry).toBeInstanceOf(SchemaRegistry);
        expect(report.registry.tables()).toEqual([]);
        expect(report.registry.enums()).toEqual([]);
    });
});

/**
 * The runtime's module cache, and why every dynamic case in these
 * suites owns its own temp root: an absolute path is evaluated once
 * per process and served from cache afterwards, so a rewrite under
 * the same path is never seen. Not the loader's doing — it reports
 * what the import hands back — but it shapes how a test of it is
 * built: a fresh root per case, never a rewrite in place.
 */
describe("SchemaSourceLoader — the per-path module cache", () => {
    test("the same absolute path rewritten and re-loaded still yields the first content, from the same reference object", async () => {
        const root = await createTemporaryRoot();
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/RewrittenTable.ts`;
        await writeFixtureFile(joinPath(root, relativePath), declarationSource("first", "first_content"));
        const entry = discoveredFile(root, relativePath);

        const first = await load([entry]);
        await writeFixtureFile(joinPath(root, relativePath), declarationSource("second", "second_content"));
        const second = await load([entry]);

        expect(first.registry.tables().map((table) => table.identityKey)).toEqual(["first_content"]);
        expect(second.registry.tables().map((table) => table.identityKey)).toEqual(["first_content"]);
        expect(second.registry.tables()[0]?.references[0]).toBe(first.registry.tables()[0]?.references[0]);
        expect(second.findings).toEqual([]);
    });

    test("the same relative path under a fresh root is a new absolute path and loads its own content", async () => {
        const relativePath = `${BILLING_SCHEMA_DIRECTORY}/PerRootTable.ts`;
        const firstRoot = await createTemporaryRoot();
        const secondRoot = await createTemporaryRoot();
        await writeFixtureFile(joinPath(firstRoot, relativePath), declarationSource("first", "first_root"));
        await writeFixtureFile(joinPath(secondRoot, relativePath), declarationSource("second", "second_root"));

        const first = await load([discoveredFile(firstRoot, relativePath)]);
        const second = await load([discoveredFile(secondRoot, relativePath)]);

        expect(first.registry.tables().map((table) => table.identityKey)).toEqual(["first_root"]);
        expect(second.registry.tables().map((table) => table.identityKey)).toEqual(["second_root"]);
        expect(second.registry.tables()[0]?.references[0]).not.toBe(first.registry.tables()[0]?.references[0]);
    });
});
