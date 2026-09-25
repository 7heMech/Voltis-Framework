import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { SchemaValidateCommand } from "@voltis/modules/Console/Commands/SchemaValidateCommand";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type { StylePalette } from "@voltis/modules/Console/Io/StylePalette";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * `voltis schema:validate` driven directly through `handle()` on the
 * bootless tier: a real `ConsoleIo` over captured streams, a
 * `CommandContext` whose basePath points at a fixture app, and a
 * hand-built `Input` — mirroring how the invoker wires a framework
 * command, minus the kernel. What is pinned here is what reaches the
 * terminal for every outcome: the no-roots refusal, the nothing-to-
 * validate comment, the verbose listing, the success line, and the
 * two-line rendering of every finding kind — plus the rejection that
 * carries the failure count.
 *
 * The static scenarios are committed under
 * `tests/fixtures/schema-validation/`; the dynamic ones (a control
 * byte in a directory name, a table name carrying DEL, two findings
 * in one file) are written into a fresh temp root per case and import
 * the framework by absolute path, since a temp root has no tsconfig
 * to resolve `@voltis/*`.
 */
const DATABASE_MAIN_PATH = fileURLToPath(new URL("../../../Database/main.ts", import.meta.url));

const NO_SCHEMA_FILES_LINE =
    "No schema files found under modules/*/Infrastructure/Persistence/Schema/ or shared/Infrastructure/Persistence/Schema/ — nothing to validate.";

const NO_SCAN_ROOTS_TAIL =
    " — schema:validate reads modules/*/Infrastructure/Persistence/Schema/ and shared/Infrastructure/Persistence/Schema/ from source, " +
    "so it runs in development against the app root, never against a production bundle.";

const VALID_APP_SUCCESS_LINE = "Schema valid: 4 table(s), 1 enum type(s) across 6 file(s) (Accounts, Billing, shared).";

const DUPLICATE_USERS_MESSAGE =
    "table 'users' is declared 2 times — modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts (legacyUsers), " +
    "modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts (users), modules/Crm/Infrastructure/Persistence/Schema/UsersTable.ts (users); " +
    "one module owns a table, and the others import its declaration";

const NEEDS_APPLICATION_MESSAGE =
    "this file, or something it imports, needs a booted application — schema:validate runs bootless; " +
    "keep declarations free of config(), db() and facade calls at module scope";

/**
 * The module directory name carrying an escape introducer — written
 * as an escape so this file stays plain text.
 */
const ESCAPED_MODULE_DIRECTORY = "Bil\x1b[31ming";

/**
 * What the sanitiser leaves of that directory name: the introducer
 * gone, the sequence remainder visible.
 */
const SANITISED_MODULE_DIRECTORY = "Bil[31ming";

type SchemaValidateHarness = {
    readonly execute: () => Promise<number>;
    readonly stdout: () => string;
    readonly stderr: () => string;
    readonly styles: StylePalette;
};

type HarnessOptions = {
    readonly verbosity?: Verbosity;
    readonly ansiMode?: AnsiMode;
};

function createSchemaValidateHarness(basePath: string, options: HarnessOptions = {}): SchemaValidateHarness
{
    const captured = CapturedConsoleStreams.create();

    // Non-TTY captured streams force interactive === false — the
    // non-interactive branch is guaranteed, never environment-dependent.
    const io = new ConsoleIo(
        {
            verbosity: options.verbosity ?? Verbosity.Normal,
            interactive: false,
            ansiMode: options.ansiMode ?? AnsiMode.Never,
        },
        captured.streams
    );

    const input = new Input({ signature: SchemaValidateCommand.signature, values: {} });

    const context = new CommandContext({
        commandName: "schema:validate",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new SchemaValidateCommand();

    // Mirrors ConsoleCommandInvoker.bindConsoleContext — the invoker
    // assigns the protected io/context fields through a structural cast.
    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };
    consoleFields.context = context;
    consoleFields.io = io;

    return {
        execute: () => command.handle(),
        stdout: () => captured.stdout(),
        stderr: () => captured.stderr(),
        styles: io.styles,
    };
}

async function expectRejection<ErrorType extends Error>(
    run: () => Promise<unknown>,
    errorClass: abstract new (...constructorArguments: never[]) => ErrorType
): Promise<ErrorType>
{
    try
    {
        await run();
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(errorClass);

        return error as ErrorType;
    }

    throw new Error("Expected the command to throw, but it completed without throwing.");
}

/** A failed validation run: the typed rejection plus what reached the terminal. */
async function expectValidationFailure(harness: SchemaValidateHarness): Promise<CommandFailedError>
{
    const failure = await expectRejection(harness.execute, CommandFailedError);

    expect(failure.exitCode).toBe(ExitCode.Failure);
    expect(failure.code).toBe("command-failed");

    return failure;
}

function fixturePath(scenario: string): string
{
    return fileURLToPath(new URL(`../fixtures/schema-validation/${scenario}`, import.meta.url));
}

/** The captured stderr as lines — the trailing newline of the last write dropped. */
function stderrLines(harness: SchemaValidateHarness): readonly string[]
{
    return harness.stderr().replace(/\n$/, "").split("\n");
}

const temporaryRoots: string[] = [];

async function createTemporaryRoot(): Promise<string>
{
    const root = await mkdtemp(joinPath(tmpdir(), "voltis-schema-validation-"));
    temporaryRoots.push(root);

    return root;
}

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

function schemaFilePath(root: string, moduleName: string, fileName: string): string
{
    return joinPath(root, "modules", moduleName, "Infrastructure/Persistence/Schema", fileName);
}

/**
 * Two properties mapped to one column name: `table()` refuses it with
 * a `SchemaDefinitionError` naming the table.
 */
function brokenTableSource(tableNameLiteral: string): string
{
    return `import { table, text } from "${DATABASE_MAIN_PATH}";

export const broken = table("${tableNameLiteral}", {
    a: text("dup"),
    b: text("dup"),
});
`;
}

function usersTableSource(): string
{
    return `import { idPrimaryKey, table, text } from "${DATABASE_MAIN_PATH}";

export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
});
`;
}

/** One file, two foreign keys, both aimed at inline tables no scanned file exports. */
function twoUnknownTargetsSource(): string
{
    return `import { foreignId, idPrimaryKey, table, text } from "${DATABASE_MAIN_PATH}";

const authors = table("authors", { id: idPrimaryKey() });
const editors = table("editors", { id: idPrimaryKey() });

export const posts = table("posts", {
    id: idPrimaryKey(),
    authorId: foreignId(() => authors.id),
    editorId: foreignId(() => editors.id),
    title: text(),
});
`;
}

beforeEach(() => {
    // A fixture that once imported under leaked global state (a bound
    // config tree, a bound database manager) stays cached for the rest
    // of the process, so every run starts from an unbound slate.
    resetFrameworkGlobals();
});

afterEach(async () => {
    for (const root of temporaryRoots.splice(0))
    {
        await rm(root, { recursive: true, force: true });
    }
});

describe("SchemaValidateCommand", () => {
    describe("command metadata and signature", () => {
        test("carries an explicit displayName and the one-line description the command list renders", () => {
            expect(SchemaValidateCommand.displayName).toBe("SchemaValidateCommand");
            expect(SchemaValidateCommand.description).toBe(
                "Check the app's table() declarations against each other: duplicate tables, foreign-key targets and enum conflicts."
            );
        });

        test("the signature is the bare schema:validate — no arguments, no options, no flags", () => {
            expect(SchemaValidateCommand.signature.commandName).toBe("schema:validate");
            expect(SchemaValidateCommand.signature.argumentDefinitions).toEqual([]);
            expect(SchemaValidateCommand.signature.optionDefinitions).toEqual([]);
        });
    });

    describe("handle — no scan roots", () => {
        test("a root with neither modules/ nor shared/ rejects via CommandFailedError (exit code 1) naming the unresolved base path, and writes nothing to either stream", async () => {
            const root = await createTemporaryRoot();
            const harness = createSchemaValidateHarness(root);

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Failure);
            expect(failure.code).toBe("command-failed");
            expect(failure.message).toBe(`No schema roots to scan under '${root}'${NO_SCAN_ROOTS_TAIL}`);
            expect(harness.stdout()).toBe("");
            expect(harness.stderr()).toBe("");
        });

        test("a base path carrying an escape introducer is sanitised in the refusal — the introducer is stripped, the sequence remainder stays visible", async () => {
            const parent = await createTemporaryRoot();
            const escapedDirectoryName = "app\x1b[31m";
            const root = joinPath(parent, escapedDirectoryName);
            await mkdir(root, { recursive: true });
            const harness = createSchemaValidateHarness(root);

            expect(escapedDirectoryName.charCodeAt(3)).toBe(0x1b);

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.message).toBe(`No schema roots to scan under '${joinPath(parent, "app[31m")}'${NO_SCAN_ROOTS_TAIL}`);
            expect(failure.message.includes("\x1b")).toBe(false);
        });
    });

    describe("handle — a scan root with no schema files", () => {
        test.each([
            ["modules/Billing/Interface", "a module with no schema directory"],
            ["shared/Domain", "a shared tree with no schema directory"],
        ])("%s — %s: returns 0 with the nothing-to-validate comment on stdout and an empty stderr", async (relativeDirectory) => {
            const root = await createTemporaryRoot();
            await mkdir(joinPath(root, relativeDirectory), { recursive: true });
            const harness = createSchemaValidateHarness(root);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toBe(`${NO_SCHEMA_FILES_LINE}\n`);
            expect(harness.stderr()).toBe("");
        });

        test("under --quiet the comment is silenced and the run still succeeds", async () => {
            const root = await createTemporaryRoot();
            await mkdir(joinPath(root, "modules/Billing/Interface"), { recursive: true });
            const harness = createSchemaValidateHarness(root, { verbosity: Verbosity.Quiet });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toBe("");
            expect(harness.stderr()).toBe("");
        });
    });

    describe("handle — a valid app", () => {
        test("at Normal verbosity prints exactly the success line — counts, plural forms and the sorted module list — with no Scanning line and an empty stderr", async () => {
            const harness = createSchemaValidateHarness(fixturePath("valid-app"));

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toBe(`${VALID_APP_SUCCESS_LINE}\n`);
            expect(harness.stdout().includes("Scanning")).toBe(false);
            expect(harness.stderr()).toBe("");
        });

        test("the module list names each module once, sorted — the Accounts barrel is a second file, not a second mention", async () => {
            const harness = createSchemaValidateHarness(fixturePath("valid-app"));

            await harness.execute();

            expect(harness.stdout()).toContain("across 6 file(s) (Accounts, Billing, shared).");
            expect(harness.stdout().match(/Accounts/g)?.length).toBe(1);
        });

        test("at Verbose verbosity lists one Scanning line per discovered file, in discovery order, before the success line", async () => {
            const harness = createSchemaValidateHarness(fixturePath("valid-app"), { verbosity: Verbosity.Verbose });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);

            // Discovery order is one localeCompare sort over both roots:
            // `index.ts` before `UsersTable.ts`, the nested `Archive/`
            // file before its sibling, every `modules/` path before
            // `shared/`.
            expect(harness.stdout()).toBe([
                "Scanning modules/Accounts/Infrastructure/Persistence/Schema/index.ts",
                "Scanning modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts",
                "Scanning modules/Billing/Infrastructure/Persistence/Schema/Archive/LedgerEntriesTable.ts",
                "Scanning modules/Billing/Infrastructure/Persistence/Schema/InvoicesTable.ts",
                "Scanning shared/Infrastructure/Persistence/Schema/PlanType.ts",
                "Scanning shared/Infrastructure/Persistence/Schema/TeamsTable.ts",
                VALID_APP_SUCCESS_LINE,
                "",
            ].join("\n"));
            expect(harness.stderr()).toBe("");
        });

        test("under --quiet the success line is silenced and the exit code is still 0", async () => {
            const harness = createSchemaValidateHarness(fixturePath("valid-app"), { verbosity: Verbosity.Quiet });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toBe("");
            expect(harness.stderr()).toBe("");
        });

        test("under AnsiMode.Always the success line carries the success glyph and the palette's own styling", async () => {
            const harness = createSchemaValidateHarness(fixturePath("valid-app"), { ansiMode: AnsiMode.Always });

            await harness.execute();

            // The glyph sits outside the styled text: the line opens
            // with it, and the green escape follows before the message.
            expect(harness.stdout()).toBe(`${harness.styles.successGlyph()}${harness.styles.success(VALID_APP_SUCCESS_LINE)}\n`);
            expect(harness.stdout().startsWith("✔ ")).toBe(true);
            expect(harness.stdout()).toContain("\x1b[");
        });

        test.each([
            ["ignored-exports", "Schema valid: 1 table(s), 0 enum type(s) across 1 file(s) (Billing)."],
            ["default-export-declaration", "Schema valid: 1 table(s), 0 enum type(s) across 1 file(s) (shared)."],
            ["discoverer-exclusions", "Schema valid: 4 table(s), 0 enum type(s) across 4 file(s) (Billing)."],
        ])("%s succeeds with exactly `%s` — exports that are no declaration, a default-exported declaration and excluded look-alikes never surface as findings", async (scenario, successLine) => {
            const harness = createSchemaValidateHarness(fixturePath(scenario));

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toBe(`${successLine}\n`);
            expect(harness.stderr()).toBe("");
        });

        test("the success line counts enum types, not declaration objects — a column's `.default()` and `.nullable()` copies fold into the type they name, and a second type still counts", async () => {
            // Four declaration objects reach the registry: the two
            // exported types, and the two column copies of `planType`
            // (`.default()` and `.nullable()` each return a new
            // declaration). They name two Postgres enum types.
            const root = await createTemporaryRoot();

            await writeFixtureFile(schemaFilePath(root, "Billing", "SubscriptionsTable.ts"), `import { enumType, idPrimaryKey, table } from "${DATABASE_MAIN_PATH}";

export const planType = enumType("plan", ["free", "pro"]);
export const statusType = enumType("subscription_status", ["active", "cancelled"]);

export const subscriptions = table("subscriptions", {
    id: idPrimaryKey(),
    plan: planType.default("free"),
    previousPlan: planType.nullable(),
    status: statusType,
});
`);

            const harness = createSchemaValidateHarness(root);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toBe("Schema valid: 1 table(s), 2 enum type(s) across 1 file(s) (Billing).\n");
            expect(harness.stderr()).toBe("");
        });
    });

    describe("handle — rendering findings", () => {
        test("a duplicate table writes two lines to stderr — the located header, then the indented message — rejects with the failure count, and leaves stdout empty", async () => {
            const harness = createSchemaValidateHarness(fixturePath("duplicate-table"));

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 1 problem(s) in 1 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts — users",
                `  ${DUPLICATE_USERS_MESSAGE}`,
            ]);
            expect(harness.stdout()).toBe("");
        });

        test("`declared 2 times` counts definitions while every export site is listed — the alias is a third site of two definitions", async () => {
            const harness = createSchemaValidateHarness(fixturePath("duplicate-table"));

            await expectValidationFailure(harness);

            const messageLine = stderrLines(harness)[1] as string;

            expect(messageLine).toContain("is declared 2 times");
            expect(messageLine.match(/UsersTable\.ts \((legacyUsers|users)\)/g)?.length).toBe(3);
        });

        test("under AnsiMode.Never the header line starts with `[` — the failure glyph is empty when output must stay plain", async () => {
            const harness = createSchemaValidateHarness(fixturePath("duplicate-table"), { ansiMode: AnsiMode.Never });

            await expectValidationFailure(harness);

            expect(harness.stderr().startsWith("[Billing] ")).toBe(true);
            expect(harness.stderr().includes("✗")).toBe(false);
        });

        test("under AnsiMode.Always the header line is the palette's error styling around the failure glyph and the located header — the sanitiser strips untrusted text, never the palette's own escapes", async () => {
            const harness = createSchemaValidateHarness(fixturePath("duplicate-table"), { ansiMode: AnsiMode.Always });

            await expectValidationFailure(harness);

            const headerLine = "✗ [Billing] modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts — users";

            expect(stderrLines(harness)[0]).toBe(harness.styles.error(headerLine));
            expect(stderrLines(harness)[1]).toBe(harness.styles.error(`  ${DUPLICATE_USERS_MESSAGE}`));
            expect(harness.stderr()).toContain("\x1b[");
        });

        test("under --quiet the findings still reach stderr and the rejection is unchanged — quiet silences noise, never failures", async () => {
            const harness = createSchemaValidateHarness(fixturePath("duplicate-table"), { verbosity: Verbosity.Quiet });

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 1 problem(s) in 1 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts — users",
                `  ${DUPLICATE_USERS_MESSAGE}`,
            ]);
            expect(harness.stdout()).toBe("");
        });

        test("an enum conflict whose first site is a standalone export renders the header without a table suffix, and the message lists both value lists", async () => {
            const harness = createSchemaValidateHarness(fixturePath("enum-conflict"));

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 1 problem(s) in 1 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/PlanType.ts",
                "  enum type 'plan' is declared with 2 different value lists — " +
                "modules/Billing/Infrastructure/Persistence/Schema/PlanType.ts (planType) with [\"free\",\"pro\"]; " +
                "modules/Crm/Infrastructure/Persistence/Schema/LeadsTable.ts (leads.plan) with [\"free\",\"pro\",\"enterprise\"]; " +
                "declare the type once and import it",
            ]);
        });

        test("discovery, loader and validator findings are re-sorted together by module — a validator finding in Alpha precedes a loader finding in Zeta", async () => {
            const harness = createSchemaValidateHarness(fixturePath("findings-across-modules"));

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 2 problem(s) in 2 file(s).");

            const lines = stderrLines(harness);

            expect(lines).toHaveLength(4);
            expect(lines[0]).toBe("[Alpha] modules/Alpha/Infrastructure/Persistence/Schema/TeamsTable.ts — teams");
            expect(lines[1]).toContain("table 'teams' is declared 2 times");
            expect(lines[2]).toBe("[Zeta] modules/Zeta/Infrastructure/Persistence/Schema/BrokenTable.ts — broken");
            expect(lines[3]).toContain("importing this file failed — SchemaDefinitionError:");
        });

        test("the failure line counts distinct files, not findings — two findings in one file report `2 problem(s) in 1 file(s)`", async () => {
            const root = await createTemporaryRoot();
            await writeFixtureFile(schemaFilePath(root, "Blog", "PostsTable.ts"), twoUnknownTargetsSource());
            const harness = createSchemaValidateHarness(root);

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 2 problem(s) in 1 file(s).");

            const lines = stderrLines(harness);

            expect(lines).toHaveLength(4);
            expect(lines[0]).toBe("[Blog] modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts — posts");
            expect(lines[1]).toContain("the foreign key 'posts_author_id_fkey' of 'posts' references 'authors.id'");
            expect(lines[2]).toBe("[Blog] modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts — posts");
            expect(lines[3]).toContain("the foreign key 'posts_editor_id_fkey' of 'posts' references 'editors.id'");
        });

        test("at Verbose verbosity the Scanning lines list every discovered file on stdout — the failing files included — before the findings render on stderr", async () => {
            const harness = createSchemaValidateHarness(fixturePath("import-failed"), { verbosity: Verbosity.Verbose });

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 4 problem(s) in 4 file(s).");
            expect(harness.stdout()).toBe([
                "Scanning modules/Billing/Infrastructure/Persistence/Schema/BareEnumTable.ts",
                "Scanning modules/Billing/Infrastructure/Persistence/Schema/BrokenTable.ts",
                "Scanning modules/Billing/Infrastructure/Persistence/Schema/ThrowsErrorTable.ts",
                "Scanning modules/Billing/Infrastructure/Persistence/Schema/ThrowsStringTable.ts",
                "Scanning modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts",
                "",
            ].join("\n"));
            expect(stderrLines(harness)).toHaveLength(8);
        });
    });

    describe("handle — foreign-key findings", () => {
        test.each([
            [
                "foreign-key-target-unknown",
                "[Blog] modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts — posts",
                "the foreign key 'posts_author_id_fkey' of 'posts' references 'authors.id', and no scanned file exports a table named 'authors' — " +
                "a table declared inline, outside Infrastructure/Persistence/Schema/, is invisible to this scan",
            ],
            [
                "foreign-key-target-ambiguous",
                "[Blog] modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts — posts",
                "the foreign key 'posts_team_id_fkey' of 'posts' references 'teams.id', and 2 scanned tables are named 'teams' (teams, crm.teams) " +
                "while none of them owns the referenced column object — import the target's declaration and reference its column",
            ],
            [
                "foreign-key-column-unknown",
                "[Blog] modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts — posts",
                "the foreign key 'posts_team_slug_fkey' of 'posts' references 'teams.slug', but 'teams' declares no column 'slug'",
            ],
            [
                "foreign-key-not-key",
                "[Accounts] modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts — users",
                "the foreign key 'users_team_id_fkey' of 'users' references 'teams' columns (legacyId), which are neither its primary key nor one of " +
                "its unique constraints — a foreign key references a whole primary key or a whole unique constraint",
            ],
        ])("%s renders its one finding under the referencing table and rejects with `1 problem(s) in 1 file(s)`", async (scenario, headerLine, message) => {
            const harness = createSchemaValidateHarness(fixturePath(scenario));

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 1 problem(s) in 1 file(s).");
            expect(stderrLines(harness)).toEqual([headerLine, `  ${message}`]);
            expect(harness.stdout()).toBe("");
        });

        test("the schema-qualified twin in foreign-key-target-ambiguous is a different identity — one ambiguity finding, never a duplicate-table finding beside it", async () => {
            const harness = createSchemaValidateHarness(fixturePath("foreign-key-target-ambiguous"));

            await expectValidationFailure(harness);

            expect(harness.stderr().includes("is declared 2 times")).toBe(false);
            expect(stderrLines(harness)).toHaveLength(2);
        });

        test("foreign-key-unresolvable renders three findings in file order — the thrown thunk, the non-column result and the two-table composite — as `3 problem(s) in 3 file(s)`", async () => {
            const harness = createSchemaValidateHarness(fixturePath("foreign-key-unresolvable"));

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 3 problem(s) in 3 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Ledger] modules/Ledger/Infrastructure/Persistence/Schema/NotAColumnTable.ts — not_a_column",
                "  the foreign key 'not_a_column_team_id_fkey' of 'not_a_column' references something that is not a column — " +
                "a references() thunk returns column references, such as () => teams.id",
                "[Ledger] modules/Ledger/Infrastructure/Persistence/Schema/ThrowingThunkTable.ts — throwing_thunk",
                "  the foreign key 'throwing_thunk_user_id_fkey' of 'throwing_thunk' could not resolve its target — " +
                "the references() thunk threw: Error: target not built yet",
                "[Ledger] modules/Ledger/Infrastructure/Persistence/Schema/TwoTablesTable.ts — two_tables",
                "  the foreign key 'two_tables_user_id_team_id_fkey' of 'two_tables' references columns of 2 different tables (users, teams) — " +
                "one foreign key references one table",
            ]);
        });
    });

    describe("handle — import findings", () => {
        test("import-failed renders every failed import with its error's instance name and continues past each — the valid sibling counts nowhere in the failure", async () => {
            const harness = createSchemaValidateHarness(fixturePath("import-failed"));

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 4 problem(s) in 4 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/BareEnumTable.ts",
                "  importing this file failed — SchemaDefinitionError: Invalid schema definition: an enum needs at least one value",
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/BrokenTable.ts — broken",
                "  importing this file failed — SchemaDefinitionError: Invalid schema definition for table 'broken', column 'b': " +
                "properties 'a' and 'b' both map to the column 'dup'",
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/ThrowsErrorTable.ts",
                "  importing this file failed — CustomFailure: the declaration threw while being imported",
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/ThrowsStringTable.ts",
                "  importing this file failed — not even an error",
            ]);
            expect(harness.stderr().includes("UsersTable.ts")).toBe(false);
        });

        test("only a SchemaDefinitionError carries a table into the header — a bare enum refusal, a custom error and a thrown string render without the suffix", async () => {
            const harness = createSchemaValidateHarness(fixturePath("import-failed"));

            await expectValidationFailure(harness);

            const headerLines = stderrLines(harness).filter((line) => line.startsWith("["));

            expect(headerLines).toHaveLength(4);
            expect(headerLines.filter((line) => line.includes(" — ")).map((line) => line.split(" — ")[1])).toEqual(["broken"]);
        });

        test("a thrown error is described by its instance `name`, not its class name — `CustomFailure:` from a class declared as `Custom`", async () => {
            const harness = createSchemaValidateHarness(fixturePath("import-failed"));

            await expectValidationFailure(harness);

            expect(harness.stderr()).toContain("failed — CustomFailure: the declaration threw while being imported");
            expect(harness.stderr().includes("Custom:")).toBe(false);
        });

        test("import-needs-application renders the one fixed bootless message for config(), env() and a facade read alike — the underlying error text never reaches the terminal", async () => {
            const harness = createSchemaValidateHarness(fixturePath("import-needs-application"));

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 3 problem(s) in 3 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Reporting] modules/Reporting/Infrastructure/Persistence/Schema/ReadsConfigTable.ts",
                `  ${NEEDS_APPLICATION_MESSAGE}`,
                "[Reporting] modules/Reporting/Infrastructure/Persistence/Schema/ReadsEnvTable.ts",
                `  ${NEEDS_APPLICATION_MESSAGE}`,
                "[Reporting] modules/Reporting/Infrastructure/Persistence/Schema/ReadsFacadeTable.ts",
                `  ${NEEDS_APPLICATION_MESSAGE}`,
            ]);

            // The three underlying errors' own wording: the config helper's
            // "was called before", the env helper's "config-loading phase",
            // the facade slot's "was used before".
            expect(harness.stderr().includes("was called before")).toBe(false);
            expect(harness.stderr().includes("config-loading phase")).toBe(false);
            expect(harness.stderr().includes("was used before")).toBe(false);
        });

        test("foreign-copy renders the impostor under the name it claims and rejects — a table reference from a second copy of the framework cannot be validated", async () => {
            const harness = createSchemaValidateHarness(fixturePath("foreign-copy"));

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 1 problem(s) in 1 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/ImpostorTable.ts — impostors",
                "  the export 'impostor' looks like a table reference but was not built by this copy of the framework — " +
                "a second copy of voltis/database is installed; declarations from it cannot be validated",
            ]);
            expect(harness.stderr().includes("hollow")).toBe(false);
            expect(harness.stderr().includes("notQuite")).toBe(false);
        });
    });

    /**
     * The scan follows symbolic links, so a link out of the app root
     * reaches the discoverer's real-path check and comes back as an
     * `outside-root` finding with no file to import. That is the one
     * way a run can have nothing to scan yet something to report: the
     * nothing-to-validate comment is for a scan with no files AND no
     * findings, and a finding alone falls through to the renderer.
     */
    describe("handle — links out of the application root", () => {
        const OUTSIDE_ROOT_TAIL = ", outside the application root — it was not imported";

        test("a root whose only schema file is a link outside the root has zero files and one finding: it renders the two-line outside-root finding, rejects with `1 problem(s) in 1 file(s)` (exit 1), and never prints the nothing-to-validate comment", async () => {
            const root = await createTemporaryRoot();
            const outsideRoot = await createTemporaryRoot();
            const outsideTargetPath = joinPath(outsideRoot, "OutsideTable.ts");
            await writeFixtureFile(outsideTargetPath, usersTableSource());
            await mkdir(dirnamePath(schemaFilePath(root, "Billing", "LinkedTable.ts")), { recursive: true });
            await symlink(outsideTargetPath, schemaFilePath(root, "Billing", "LinkedTable.ts"));
            const harness = createSchemaValidateHarness(root);

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 1 problem(s) in 1 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/LinkedTable.ts",
                `  this file resolves to '${await realpath(outsideTargetPath)}'${OUTSIDE_ROOT_TAIL}`,
            ]);
            expect(harness.stdout()).toBe("");
            expect(harness.stdout().includes(NO_SCHEMA_FILES_LINE)).toBe(false);
        });

        test("at Verbose verbosity the same run prints no Scanning line — nothing was discovered to list — and still rejects on the finding alone", async () => {
            const root = await createTemporaryRoot();
            const outsideRoot = await createTemporaryRoot();
            const outsideTargetPath = joinPath(outsideRoot, "OutsideTable.ts");
            await writeFixtureFile(outsideTargetPath, usersTableSource());
            await mkdir(dirnamePath(schemaFilePath(root, "Billing", "LinkedTable.ts")), { recursive: true });
            await symlink(outsideTargetPath, schemaFilePath(root, "Billing", "LinkedTable.ts"));
            const harness = createSchemaValidateHarness(root, { verbosity: Verbosity.Verbose });

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 1 problem(s) in 1 file(s).");
            expect(harness.stdout()).toBe("");
            expect(stderrLines(harness)).toHaveLength(2);
            expect(stderrLines(harness)[1]).toContain(OUTSIDE_ROOT_TAIL);
        });

        test("a module directory that is a link outside the root renders one finding per file under it, in file order, and counts every one — the real module beside it is validated and named nowhere", async () => {
            const root = await createTemporaryRoot();
            const outsideRoot = await createTemporaryRoot();
            const outsideUsersPath = joinPath(outsideRoot, "Infrastructure/Persistence/Schema/UsersTable.ts");
            const outsideTeamsPath = joinPath(outsideRoot, "Infrastructure/Persistence/Schema/Archive/TeamsTable.ts");
            await writeFixtureFile(outsideUsersPath, usersTableSource());
            await writeFixtureFile(outsideTeamsPath, usersTableSource());
            await writeFixtureFile(schemaFilePath(root, "Crm", "LeadsTable.ts"), usersTableSource());
            await symlink(outsideRoot, joinPath(root, "modules/Billing"));
            const harness = createSchemaValidateHarness(root, { verbosity: Verbosity.Verbose });

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 2 problem(s) in 2 file(s).");
            expect(stderrLines(harness)).toEqual([
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/Archive/TeamsTable.ts",
                `  this file resolves to '${await realpath(outsideTeamsPath)}'${OUTSIDE_ROOT_TAIL}`,
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts",
                `  this file resolves to '${await realpath(outsideUsersPath)}'${OUTSIDE_ROOT_TAIL}`,
            ]);
            expect(harness.stdout()).toBe("Scanning modules/Crm/Infrastructure/Persistence/Schema/LeadsTable.ts\n");
            expect(harness.stderr().includes("Crm")).toBe(false);
        });
    });

    describe("handle — every rendered string is sanitised at the render site", () => {
        test("a module directory carrying an escape introducer reaches stderr with the introducer stripped from both the module label and the file path, and no escape byte in either stream", async () => {
            const root = await createTemporaryRoot();
            await writeFixtureFile(schemaFilePath(root, ESCAPED_MODULE_DIRECTORY, "BrokenTable.ts"), brokenTableSource("broken"));
            const harness = createSchemaValidateHarness(root);

            expect(ESCAPED_MODULE_DIRECTORY.charCodeAt(3)).toBe(0x1b);

            const failure = await expectValidationFailure(harness);

            expect(failure.message).toBe("Schema validation failed: 1 problem(s) in 1 file(s).");
            expect(stderrLines(harness)[0]).toBe(
                `[${SANITISED_MODULE_DIRECTORY}] modules/${SANITISED_MODULE_DIRECTORY}/Infrastructure/Persistence/Schema/BrokenTable.ts — broken`
            );
            expect(harness.stderr().includes("\x1b")).toBe(false);
            expect(harness.stdout().includes("\x1b")).toBe(false);
        });

        test("the same directory's valid twin is sanitised in the verbose Scanning line and in the success line's module list", async () => {
            const root = await createTemporaryRoot();
            await writeFixtureFile(schemaFilePath(root, ESCAPED_MODULE_DIRECTORY, "UsersTable.ts"), usersTableSource());
            const harness = createSchemaValidateHarness(root, { verbosity: Verbosity.Verbose });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toBe([
                `Scanning modules/${SANITISED_MODULE_DIRECTORY}/Infrastructure/Persistence/Schema/UsersTable.ts`,
                `Schema valid: 1 table(s), 0 enum type(s) across 1 file(s) (${SANITISED_MODULE_DIRECTORY}).`,
                "",
            ].join("\n"));
            expect(harness.stdout().includes("\x1b")).toBe(false);
            expect(harness.stderr()).toBe("");
        });

        test("a table name carrying DEL is stripped from both the header suffix and the import-failed message", async () => {
            const root = await createTemporaryRoot();

            // The fixture source spells the DEL as the escape `\x7F`, so
            // the file on disk stays plain text; the table name the
            // declaration builds at import carries the real byte.
            await writeFixtureFile(schemaFilePath(root, "Billing", "BrokenTable.ts"), brokenTableSource("bro\\x7Fken"));
            const harness = createSchemaValidateHarness(root);

            expect("bro\x7Fken".charCodeAt(3)).toBe(0x7f);

            await expectValidationFailure(harness);

            expect(stderrLines(harness)).toEqual([
                "[Billing] modules/Billing/Infrastructure/Persistence/Schema/BrokenTable.ts — broken",
                "  importing this file failed — SchemaDefinitionError: Invalid schema definition for table 'broken', column 'b': " +
                "properties 'a' and 'b' both map to the column 'dup'",
            ]);
            expect(harness.stderr().includes("\x7F")).toBe(false);
        });
    });
});
