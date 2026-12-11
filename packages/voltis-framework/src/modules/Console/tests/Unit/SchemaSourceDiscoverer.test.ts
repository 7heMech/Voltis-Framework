import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { SchemaFindingKind } from "#voltis/modules/Database/Schema/Registry/Types/SchemaFindingKind";
import { SchemaSourceDiscoverer } from "#voltis/modules/Console/SchemaValidation/SchemaSourceDiscoverer";
import type { DiscoveredSchemaSourceFile } from "#voltis/modules/Console/SchemaValidation/Types/DiscoveredSchemaSourceFile";
import type { SchemaFinding } from "#voltis/modules/Database/Schema/Registry/Types/SchemaFinding";
import type { SchemaSourceDiscovery } from "#voltis/modules/Console/SchemaValidation/Types/SchemaSourceDiscovery";

/**
 * The scan `schema:validate` starts from: which directories count as
 * roots, which files under them are candidates, which are excluded,
 * how each is attributed to a module, and how the two roots are
 * ordered into one list. The discoverer never imports anything, so
 * every case here reads the discovery result and nothing else.
 *
 * Static scenarios come from the committed fixture tree; anything the
 * repository cannot hold (a `node_modules/` directory, a `*.test.ts`
 * file the runner would collect, a symbolic link, a control byte in a
 * directory name) is built at runtime under its own temp root.
 */

type ScannedDiscovery = Extract<SchemaSourceDiscovery, { readonly outcome: "scanned" }>;

const BILLING_SCHEMA_DIRECTORY = "modules/Billing/Infrastructure/Persistence/Schema";
const SHARED_SCHEMA_DIRECTORY = "shared/Infrastructure/Persistence/Schema";

const databaseMainPath = fileURLToPath(new URL("../../../Database/main.ts", import.meta.url));

const tempRootsToRemove: string[] = [];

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
 * A real declaration importing the framework by absolute path, so a
 * temp root — which has no tsconfig to map `#voltis/*` — still holds
 * what a userland schema file holds. The discoverer never imports it;
 * the shape is kept honest for the reader.
 */
function declarationSource(constName: string, tableName: string): string
{
    return `import { idPrimaryKey, table } from "${databaseMainPath}";\n\n` +
        `export const ${constName} = table("${tableName}", {\n    id: idPrimaryKey(),\n});\n`;
}

async function discover(basePath: string): Promise<SchemaSourceDiscovery>
{
    return new SchemaSourceDiscoverer().discover(basePath);
}

async function discoverExpectingScan(basePath: string): Promise<ScannedDiscovery>
{
    const discovery = await discover(basePath);

    expect(discovery.outcome).toBe("scanned");

    if (discovery.outcome !== "scanned")
    {
        throw new Error("unreachable: the outcome was asserted to be 'scanned' above");
    }

    return discovery;
}

function relativePathsOf(files: readonly DiscoveredSchemaSourceFile[]): readonly string[]
{
    return files.map((file) => file.relativePath);
}

/**
 * The discoverer sorts `files` but leaves `findings` in scan order —
 * the command re-sorts every finding at the render site — so a case
 * that expects several findings sorts them by file before comparing.
 */
function findingsSortedByFile(findings: readonly SchemaFinding[]): readonly SchemaFinding[]
{
    return [...findings].sort((left, right) => left.source.file.localeCompare(right.source.file));
}

function outsideRootFinding(relativeLinkPath: string, module: string, realTargetPath: string): SchemaFinding
{
    return {
        kind: SchemaFindingKind.OutsideRoot,
        source: { module, file: relativeLinkPath },
        tableName: null,
        message: `this file resolves to '${realTargetPath}', outside the application root — it was not imported`,
    };
}

describe("SchemaSourceDiscoverer — scan roots", () => {
    test("a root with neither modules/ nor shared/ yields exactly { outcome: 'no-scan-roots' } and no files or findings keys", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, "package.json"), "{ \"name\": \"fixture-app\" }\n");

        const discovery = await discover(root);

        expect(discovery).toEqual({ outcome: "no-scan-roots" });
        expect(Object.keys(discovery)).toEqual(["outcome"]);
    });

    test.each([
        ["modules"],
        ["shared"],
    ])("a plain file named '%s' is not a scan root — the root must be a directory", async (rootName) => {
        const root = await createTemporaryRoot();
        await writeFile(joinPath(root, rootName), "not a directory\n", "utf-8");

        expect(await discover(root)).toEqual({ outcome: "no-scan-roots" });
    });

    test("shared/ alone is a scan root: the shared-only fixture scans to its one file attributed to 'shared'", async () => {
        const basePath = fixturePath("default-export-declaration");

        const { files, findings } = await discoverExpectingScan(basePath);

        expect(files).toEqual([
            {
                absolutePath: joinPath(basePath, `${SHARED_SCHEMA_DIRECTORY}/AuditsTable.ts`),
                relativePath: `${SHARED_SCHEMA_DIRECTORY}/AuditsTable.ts`,
                source: { module: "shared", file: `${SHARED_SCHEMA_DIRECTORY}/AuditsTable.ts` },
            },
        ]);
        expect(findings).toEqual([]);
    });

    test("an empty modules/ directory is a scan root that scans to no files and no findings", async () => {
        const root = await createTemporaryRoot();
        await mkdir(joinPath(root, "modules"), { recursive: true });

        const discovery = await discoverExpectingScan(root);

        expect(discovery).toEqual({ outcome: "scanned", files: [], findings: [] });
    });

    test("a module with no Infrastructure/Persistence/Schema/ directory contributes nothing — a scan, not a missing root", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, "modules/Billing/BillingModule.ts"), "export class BillingModule {}\n");
        await writeFixtureFile(joinPath(root, "modules/Billing/Domain/Entities/Invoice.ts"), "export class Invoice {}\n");

        const { files, findings } = await discoverExpectingScan(root);

        expect(files).toEqual([]);
        expect(findings).toEqual([]);
    });

    test("the scanned outcome carries exactly the outcome, files and findings keys", async () => {
        const discovery = await discoverExpectingScan(fixturePath("valid-app"));

        expect(Object.keys(discovery).sort()).toEqual(["files", "findings", "outcome"]);
    });
});

describe("SchemaSourceDiscoverer — discovered files over the valid app", () => {
    test("both roots are walked, the nested Archive/ directory included, into one list sorted across roots by localeCompare", async () => {
        const basePath = fixturePath("valid-app");

        const { files, findings } = await discoverExpectingScan(basePath);

        const expectedOrder = [
            "modules/Accounts/Infrastructure/Persistence/Schema/index.ts",
            "modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts",
            "modules/Billing/Infrastructure/Persistence/Schema/Archive/LedgerEntriesTable.ts",
            "modules/Billing/Infrastructure/Persistence/Schema/InvoicesTable.ts",
            "shared/Infrastructure/Persistence/Schema/PlanType.ts",
            "shared/Infrastructure/Persistence/Schema/TeamsTable.ts",
        ];

        expect(relativePathsOf(files)).toEqual(expectedOrder);
        expect(relativePathsOf(files)).toEqual([...expectedOrder].sort((left, right) => left.localeCompare(right)));
        expect(findings).toEqual([]);
    });

    test("every entry has a slash-separated relativePath, an absolutePath of join(basePath, relativePath) and a source naming its file", async () => {
        const basePath = fixturePath("valid-app");

        const { files } = await discoverExpectingScan(basePath);

        expect(files).toHaveLength(6);

        for (const file of files)
        {
            expect(file.relativePath).not.toContain("\\");
            expect(file.relativePath.startsWith("modules/") || file.relativePath.startsWith("shared/")).toBe(true);
            expect(file.absolutePath).toBe(joinPath(basePath, file.relativePath));
            expect(file.source.file).toBe(file.relativePath);
        }
    });

    test("a file under modules/<Name>/ is attributed to that module and a file under shared/ to 'shared'", async () => {
        const basePath = fixturePath("valid-app");

        const { files } = await discoverExpectingScan(basePath);

        expect(files.map((file) => file.source)).toEqual([
            { module: "Accounts", file: "modules/Accounts/Infrastructure/Persistence/Schema/index.ts" },
            { module: "Accounts", file: "modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts" },
            { module: "Billing", file: "modules/Billing/Infrastructure/Persistence/Schema/Archive/LedgerEntriesTable.ts" },
            { module: "Billing", file: "modules/Billing/Infrastructure/Persistence/Schema/InvoicesTable.ts" },
            { module: "shared", file: "shared/Infrastructure/Persistence/Schema/PlanType.ts" },
            { module: "shared", file: "shared/Infrastructure/Persistence/Schema/TeamsTable.ts" },
        ]);
    });

    test("a schema file outside the two conventional directories is invisible to the scan", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/InvoicesTable.ts`), declarationSource("invoices", "invoices"));
        await writeFixtureFile(joinPath(root, "modules/Billing/Domain/Schema/StrayTable.ts"), declarationSource("stray", "stray"));
        await writeFixtureFile(joinPath(root, "modules/Billing/Infrastructure/Persistence/StrayTable.ts"), declarationSource("stray", "stray"));
        await writeFixtureFile(joinPath(root, "shared/Domain/Schema/StrayTable.ts"), declarationSource("stray", "stray"));
        await writeFixtureFile(joinPath(root, "StrayTable.ts"), declarationSource("stray", "stray"));

        const { files } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual([`${BILLING_SCHEMA_DIRECTORY}/InvoicesTable.ts`]);
    });
});

describe("SchemaSourceDiscoverer — exclusions", () => {
    test("tests/, dist/ and build/ directories and *.d.ts files are excluded while the look-alike names beside them are kept", async () => {
        const basePath = fixturePath("discoverer-exclusions");

        const { files, findings } = await discoverExpectingScan(basePath);

        expect(relativePathsOf(files)).toEqual([
            `${BILLING_SCHEMA_DIRECTORY}/BuildsTable.ts`,
            `${BILLING_SCHEMA_DIRECTORY}/Distribution/ListsTable.ts`,
            `${BILLING_SCHEMA_DIRECTORY}/TestsTable.ts`,
            `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`,
        ]);
        expect(findings).toEqual([]);
    });

    test("the exclusion patterns match whole directory segments, so 'TestsTable.ts', 'BuildsTable.ts' and 'Distribution/' survive", async () => {
        const { files } = await discoverExpectingScan(fixturePath("discoverer-exclusions"));

        const relativePaths = relativePathsOf(files);

        expect(relativePaths).toContain(`${BILLING_SCHEMA_DIRECTORY}/TestsTable.ts`);
        expect(relativePaths).toContain(`${BILLING_SCHEMA_DIRECTORY}/BuildsTable.ts`);
        expect(relativePaths).toContain(`${BILLING_SCHEMA_DIRECTORY}/Distribution/ListsTable.ts`);
        expect(relativePaths).not.toContain(`${BILLING_SCHEMA_DIRECTORY}/tests/FixtureTable.ts`);
        expect(relativePaths).not.toContain(`${BILLING_SCHEMA_DIRECTORY}/dist/BuiltTable.ts`);
        expect(relativePaths).not.toContain(`${BILLING_SCHEMA_DIRECTORY}/build/BuiltTable.ts`);
        expect(relativePaths).not.toContain(`${BILLING_SCHEMA_DIRECTORY}/UsersTable.d.ts`);
    });

    test("a non-TypeScript file in the schema directory is never a candidate — README.md is neither discovered nor a finding", async () => {
        const { files, findings } = await discoverExpectingScan(fixturePath("discoverer-exclusions"));

        expect(relativePathsOf(files).some((relativePath) => relativePath.endsWith(".md"))).toBe(false);
        expect(findings).toEqual([]);
    });

    test.each([
        ["a node_modules/ directory", "node_modules/pkg/LeakTable.ts"],
        ["a *.test.ts file", "UsersTable.test.ts"],
        ["a *.spec.ts file", "UsersTable.spec.ts"],
    ])("%s inside the schema directory is excluded while the real declaration beside it is kept", async (_label, excludedRelativePath) => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/${excludedRelativePath}`), declarationSource("leaked", "users"));

        const { files, findings } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual([`${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`]);
        expect(findings).toEqual([]);
    });

    test("the exclusions apply under shared/ exactly as under modules/", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, `${SHARED_SCHEMA_DIRECTORY}/TeamsTable.ts`), declarationSource("teams", "teams"));
        await writeFixtureFile(joinPath(root, `${SHARED_SCHEMA_DIRECTORY}/tests/TeamsTable.ts`), declarationSource("teams", "teams"));
        await writeFixtureFile(joinPath(root, `${SHARED_SCHEMA_DIRECTORY}/dist/TeamsTable.ts`), declarationSource("teams", "teams"));
        await writeFixtureFile(joinPath(root, `${SHARED_SCHEMA_DIRECTORY}/TeamsTable.d.ts`), "export declare const teams: unknown;\n");
        await writeFixtureFile(joinPath(root, `${SHARED_SCHEMA_DIRECTORY}/TeamsTable.spec.ts`), declarationSource("teams", "teams"));

        const { files } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual([`${SHARED_SCHEMA_DIRECTORY}/TeamsTable.ts`]);
    });
});

describe("SchemaSourceDiscoverer — the base path as given", () => {
    test("a base path carrying a '..' segment scans, absolutePath is the normalised join, and nothing is a false outside-root", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));
        const traversingBasePath = `${root}/modules/..`;

        const { files, findings } = await discoverExpectingScan(traversingBasePath);

        expect(files).toHaveLength(1);
        expect(files[0]?.absolutePath).toBe(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`));
        expect(files[0]?.relativePath).toBe(`${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`);
        expect(findings).toEqual([]);
    });

    test("a base path with a trailing slash produces the same entries as one without", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));

        const plain = await discoverExpectingScan(root);
        const trailing = await discoverExpectingScan(`${root}/`);

        expect(trailing.files).toEqual(plain.files);
        expect(trailing.findings).toEqual([]);
    });

    /**
     * The real-path containment check resolves BOTH sides: the base
     * path and each file. A base path that is itself a link (macOS's
     * `tmpdir()` is one, into `/private/var`) therefore never makes
     * its own files look foreign, and `absolutePath` keeps the base
     * path exactly as passed rather than its resolved form.
     */
    test("a base path that is itself a symbolic link is realpath'd on both sides: no outside-root finding, absolutePath under the path as passed", async () => {
        const realRoot = await createTemporaryRoot();
        const linkedRoot = joinPath(await createTemporaryRoot(), "app-link");
        await writeFixtureFile(joinPath(realRoot, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));
        await symlink(realRoot, linkedRoot);

        const { files, findings } = await discoverExpectingScan(linkedRoot);

        expect(findings).toEqual([]);
        expect(files).toHaveLength(1);
        expect(files[0]?.absolutePath).toBe(joinPath(linkedRoot, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`));
        expect(await realpath(files[0]?.absolutePath ?? "")).toBe(await realpath(joinPath(realRoot, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`)));
        expect(await realpath(linkedRoot)).not.toBe(linkedRoot);
    });
});

/**
 * The scan runs `Bun.Glob.scan` with `onlyFiles: true` and
 * `followSymlinks: true`, so a symbolic link is followed like any
 * other entry: a linked FILE is yielded under the link's own path
 * (a link to a sibling inside the root is a second discovery of the
 * same declaration), and a linked DIRECTORY at any segment — a nested
 * `Archive/`, the `Schema/` directory, a whole module, a scan root —
 * is walked. Containment is then the real-path check on the route
 * from the real root to the real file: a route that IS `..` or starts
 * with `..` and the separator escapes the root and is reported as
 * `outside-root`, never imported; a directory whose own name merely
 * begins with two dots (`..vendored`) is inside it, so a link into
 * one is discovered like any other file.
 *
 * A DANGLING link is the one shape the glob does not yield: it never
 * reaches the loop, so it raises no finding and the scan continues
 * past it. The `import-failed` catch around the discoverer's own
 * `realpath` call is therefore not a symlink path at all — it covers
 * a file removed between the glob's yield and that resolution, a race
 * no case can reach deterministically, so nothing here pins it.
 */
describe("SchemaSourceDiscoverer — symbolic links", () => {
    test("a link to a file outside the root is yielded and reported: one outside-root finding under the link's path, absent from files, while the real sibling is discovered", async () => {
        const root = await createTemporaryRoot();
        const outsideRoot = await createTemporaryRoot();
        const outsideTargetPath = joinPath(outsideRoot, "OutsideTable.ts");
        const linkRelativePath = `${BILLING_SCHEMA_DIRECTORY}/LinkedTable.ts`;
        await writeFixtureFile(outsideTargetPath, declarationSource("outside", "outside"));
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));
        await symlink(outsideTargetPath, joinPath(root, linkRelativePath));

        const { files, findings } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual([`${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`]);
        expect(findings).toEqual([outsideRootFinding(linkRelativePath, "Billing", await realpath(outsideTargetPath))]);
    });

    test("the outside-root message quotes the target's REAL path, not the link's — on a platform whose temp directory is itself a link the two differ", async () => {
        const root = await createTemporaryRoot();
        const outsideRoot = await createTemporaryRoot();
        const outsideTargetPath = joinPath(outsideRoot, "OutsideTable.ts");
        await writeFixtureFile(outsideTargetPath, declarationSource("outside", "outside"));
        await mkdir(joinPath(root, BILLING_SCHEMA_DIRECTORY), { recursive: true });
        await symlink(outsideTargetPath, joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/LinkedTable.ts`));

        const { findings } = await discoverExpectingScan(root);

        const message = findings[0]?.message ?? "";
        const realTargetPath = await realpath(outsideTargetPath);

        expect(findings).toHaveLength(1);
        expect(findings[0]?.kind).toBe(SchemaFindingKind.OutsideRoot);
        expect(message).toContain(`'${realTargetPath}'`);
        expect(message.includes(`'${joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/LinkedTable.ts`)}'`)).toBe(false);
        expect(message.endsWith(", outside the application root — it was not imported")).toBe(true);
    });

    test.each([
        ["an absolute target", (root: string) => joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`)],
        ["a relative target", (_root: string) => "UsersTable.ts"],
    ])("a link with %s to a sibling inside the root is yielded as a second file under the link's own path — the same declaration reaches the loader twice", async (_label, linkTarget) => {
        const root = await createTemporaryRoot();
        const linkRelativePath = `${BILLING_SCHEMA_DIRECTORY}/SiblingLinkTable.ts`;
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));
        await symlink(linkTarget(root), joinPath(root, linkRelativePath));

        const { files, findings } = await discoverExpectingScan(root);

        expect(files).toEqual([
            {
                absolutePath: joinPath(root, linkRelativePath),
                relativePath: linkRelativePath,
                source: { module: "Billing", file: linkRelativePath },
            },
            {
                absolutePath: joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`),
                relativePath: `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`,
                source: { module: "Billing", file: `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts` },
            },
        ]);
        expect(findings).toEqual([]);
        expect(await realpath(files[0]?.absolutePath ?? "")).toBe(await realpath(files[1]?.absolutePath ?? ""));
    });

    /**
     * Regression: a containment test of `startsWith("..")` alone
     * misreports a real file under a root-level directory named
     * `..vendored` as outside the root, because the route from the
     * root begins with two dots without being a parent step. The
     * separator is part of the test — only `..` itself, or `..`
     * followed by the separator, escapes — so this route is inside.
     */
    test("Regression: a link into a root-level directory whose name begins with two dots ('..vendored') is inside the root — discovered under the link's path with no finding", async () => {
        const root = await createTemporaryRoot();
        const vendoredTargetPath = joinPath(root, "..vendored/VendoredTable.ts");
        const linkRelativePath = `${BILLING_SCHEMA_DIRECTORY}/VendoredTable.ts`;
        await writeFixtureFile(vendoredTargetPath, declarationSource("vendored", "vendored"));
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));
        await symlink(vendoredTargetPath, joinPath(root, linkRelativePath));

        const { files, findings } = await discoverExpectingScan(root);

        expect(findings).toEqual([]);
        expect(files).toEqual([
            {
                absolutePath: joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`),
                relativePath: `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`,
                source: { module: "Billing", file: `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts` },
            },
            {
                absolutePath: joinPath(root, linkRelativePath),
                relativePath: linkRelativePath,
                source: { module: "Billing", file: linkRelativePath },
            },
        ]);
        expect(await realpath(files[1]?.absolutePath ?? "")).toBe(await realpath(vendoredTargetPath));
        expect(await realpath(vendoredTargetPath)).toStartWith(`${await realpath(root)}/..vendored/`);
    });

    test("a dangling link beside a valid file is not yielded: no finding, and the valid sibling is still discovered", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));
        await symlink(
            joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/RemovedTable.ts`),
            joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/DanglingTable.ts`)
        );

        const { files, findings } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual([`${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`]);
        expect(findings).toEqual([]);
    });

    test("a dangling link in a directory position is not walked either: no finding, and the valid sibling is still discovered", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`), declarationSource("users", "users"));
        await symlink(
            joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/RemovedDirectory`),
            joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/Archive`)
        );

        const { files, findings } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual([`${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`]);
        expect(findings).toEqual([]);
    });

    test("a schema directory that is a link to a directory outside the root is walked, and every file under it is reported: no files, one outside-root finding per file", async () => {
        const root = await createTemporaryRoot();
        const outsideRoot = await createTemporaryRoot();
        await writeFixtureFile(joinPath(outsideRoot, "UsersTable.ts"), declarationSource("users", "users"));
        await writeFixtureFile(joinPath(outsideRoot, "TeamsTable.ts"), declarationSource("teams", "teams"));
        await mkdir(joinPath(root, "modules/Billing/Infrastructure/Persistence"), { recursive: true });
        await symlink(outsideRoot, joinPath(root, BILLING_SCHEMA_DIRECTORY));

        const { files, findings } = await discoverExpectingScan(root);

        expect(files).toEqual([]);
        expect(findingsSortedByFile(findings)).toEqual([
            outsideRootFinding(`${BILLING_SCHEMA_DIRECTORY}/TeamsTable.ts`, "Billing", await realpath(joinPath(outsideRoot, "TeamsTable.ts"))),
            outsideRootFinding(`${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`, "Billing", await realpath(joinPath(outsideRoot, "UsersTable.ts"))),
        ]);
    });

    test("a nested directory under Schema/ that is a link outside the root is walked: its file raises outside-root, while the real files beside it are discovered", async () => {
        const root = await createTemporaryRoot();
        const outsideRoot = await createTemporaryRoot();
        const outsideTargetPath = joinPath(outsideRoot, "LedgerEntriesTable.ts");
        await writeFixtureFile(outsideTargetPath, declarationSource("ledgerEntries", "ledger_entries"));
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/InvoicesTable.ts`), declarationSource("invoices", "invoices"));
        await symlink(outsideRoot, joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/Archive`));

        const { files, findings } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual([`${BILLING_SCHEMA_DIRECTORY}/InvoicesTable.ts`]);
        expect(findings).toEqual([
            outsideRootFinding(`${BILLING_SCHEMA_DIRECTORY}/Archive/LedgerEntriesTable.ts`, "Billing", await realpath(outsideTargetPath)),
        ]);
    });

    test("a nested directory under Schema/ that is a link to a sibling directory inside the root is walked like a real one — its files are discovered a second time under the link's path", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/Archive/LedgerEntriesTable.ts`), declarationSource("ledgerEntries", "ledger_entries"));
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/InvoicesTable.ts`), declarationSource("invoices", "invoices"));
        await symlink(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/Archive`), joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/Mirror`));

        const { files, findings } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual([
            `${BILLING_SCHEMA_DIRECTORY}/Archive/LedgerEntriesTable.ts`,
            `${BILLING_SCHEMA_DIRECTORY}/InvoicesTable.ts`,
            `${BILLING_SCHEMA_DIRECTORY}/Mirror/LedgerEntriesTable.ts`,
        ]);
        expect(files[2]?.absolutePath).toBe(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/Mirror/LedgerEntriesTable.ts`));
        expect(files[2]?.source).toEqual({ module: "Billing", file: `${BILLING_SCHEMA_DIRECTORY}/Mirror/LedgerEntriesTable.ts` });
        expect(findings).toEqual([]);
    });

    test.each([
        ["a module directory", "modules/Billing", "Billing"],
        ["the shared/ root", "shared", "shared"],
    ])("%s that is a link to a directory outside the root is walked: every file under it raises outside-root attributed to the link's own path, while the real module beside it is discovered", async (_label, linkRelativeDirectory, expectedModule) => {
        const root = await createTemporaryRoot();
        const outsideRoot = await createTemporaryRoot();
        const schemaDirectoryUnderTarget = "Infrastructure/Persistence/Schema";
        await writeFixtureFile(joinPath(outsideRoot, `${schemaDirectoryUnderTarget}/UsersTable.ts`), declarationSource("users", "users"));
        await writeFixtureFile(joinPath(outsideRoot, `${schemaDirectoryUnderTarget}/Archive/TeamsTable.ts`), declarationSource("teams", "teams"));
        await writeFixtureFile(joinPath(root, "modules/Crm/Infrastructure/Persistence/Schema/LeadsTable.ts"), declarationSource("leads", "leads"));
        await mkdir(dirnamePath(joinPath(root, linkRelativeDirectory)), { recursive: true });
        await symlink(outsideRoot, joinPath(root, linkRelativeDirectory));

        const { files, findings } = await discoverExpectingScan(root);

        expect(relativePathsOf(files)).toEqual(["modules/Crm/Infrastructure/Persistence/Schema/LeadsTable.ts"]);
        expect(findingsSortedByFile(findings)).toEqual([
            outsideRootFinding(
                `${linkRelativeDirectory}/${schemaDirectoryUnderTarget}/Archive/TeamsTable.ts`,
                expectedModule,
                await realpath(joinPath(outsideRoot, `${schemaDirectoryUnderTarget}/Archive/TeamsTable.ts`))
            ),
            outsideRootFinding(
                `${linkRelativeDirectory}/${schemaDirectoryUnderTarget}/UsersTable.ts`,
                expectedModule,
                await realpath(joinPath(outsideRoot, `${schemaDirectoryUnderTarget}/UsersTable.ts`))
            ),
        ]);
    });

    test("a modules/ root that is itself a link to a directory inside the root counts as a scan root and is walked like a real one", async () => {
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, "real-modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts"), declarationSource("users", "users"));
        await symlink(joinPath(root, "real-modules"), joinPath(root, "modules"));

        const { files, findings } = await discoverExpectingScan(root);

        expect(files).toEqual([
            {
                absolutePath: joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`),
                relativePath: `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts`,
                source: { module: "Billing", file: `${BILLING_SCHEMA_DIRECTORY}/UsersTable.ts` },
            },
        ]);
        expect(findings).toEqual([]);
    });
});

describe("SchemaSourceDiscoverer — raw names", () => {
    test.each([
        ["an ANSI escape", "\x1b[31m", 0x1b],
        ["a DEL byte", "\x7f", 0x7f],
    ])("a module directory carrying %s reaches source.module raw — the discoverer never sanitises; the command does at the render site", async (_label, controlSequence, expectedCode) => {
        const moduleName = `Bil${controlSequence}ling`;
        const relativePath = `modules/${moduleName}/Infrastructure/Persistence/Schema/BrokenTable.ts`;
        const root = await createTemporaryRoot();
        await writeFixtureFile(joinPath(root, relativePath), declarationSource("broken", "broken"));

        const { files, findings } = await discoverExpectingScan(root);

        expect(moduleName.charCodeAt(3)).toBe(expectedCode);
        expect(files).toHaveLength(1);
        expect(files[0]?.source.module).toBe(moduleName);
        expect(files[0]?.source.module.charCodeAt(3)).toBe(expectedCode);
        expect(files[0]?.relativePath).toBe(relativePath);
        expect(files[0]?.absolutePath).toBe(joinPath(root, relativePath));
        expect(findings).toEqual([]);
    });

    /**
     * The name is compared in NFC because a filesystem may hand back
     * either normalisation form; what is pinned is that the scan
     * attributes and sorts a non-ASCII module name like any other.
     */
    test("a module name carrying non-ASCII characters is attributed as the filesystem reports it and sorted with the others by localeCompare", async () => {
        const root = await createTemporaryRoot();
        const accentedRelativePath = "modules/Comptabilité/Infrastructure/Persistence/Schema/FacturesTable.ts";
        await writeFixtureFile(joinPath(root, accentedRelativePath), declarationSource("factures", "factures"));
        await writeFixtureFile(joinPath(root, `${BILLING_SCHEMA_DIRECTORY}/InvoicesTable.ts`), declarationSource("invoices", "invoices"));
        await writeFixtureFile(joinPath(root, "modules/Crm/Infrastructure/Persistence/Schema/LeadsTable.ts"), declarationSource("leads", "leads"));

        const { files } = await discoverExpectingScan(root);

        const relativePaths = relativePathsOf(files);

        expect(relativePaths.map((relativePath) => relativePath.normalize("NFC"))).toContain(accentedRelativePath);
        expect(files.find((file) => file.relativePath === accentedRelativePath)?.source.module).toBe("Comptabilité");
        expect(relativePaths).toEqual([...relativePaths].sort((left, right) => left.localeCompare(right)));
    });
});
