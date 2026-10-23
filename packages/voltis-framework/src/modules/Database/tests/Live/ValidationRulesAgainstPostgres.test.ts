import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Application } from "@voltis/modules/System/Application";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { backendStates, withLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { db } from "@voltis/modules/Database/Helpers/db";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { index } from "@voltis/modules/Database/Schema/Helpers/index";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { resetGlobalDatabaseManager, setGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { v } from "@voltis/modules/Validation/Helpers/v";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { SchemaShape } from "@voltis/modules/Validation/SchemaValidator";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * The `unique()` and `exists()` validation rules against a real
 * server. Each is one query, so what matters is what that query asks
 * and where it runs: the server's own comparison decides every answer
 * — a citext column's case folding, a uuid compared by value in any
 * spelling the server reads — and only the server can show that a
 * rule scoped with `where` gives the answer the partial unique index
 * it mirrors gives an insert. A fake can only repeat what the test
 * told it.
 *
 * The rules query on a caller's behalf, so they must never cost the
 * caller anything the server would charge. A value the column cannot
 * hold is judged in JavaScript first: sent as a comparison, most such
 * values are refused by the server — and inside a transaction a
 * refused statement dooms the caller's whole transaction — while an
 * integer past `Number.MAX_SAFE_INTEGER` has already become its
 * neighbour, which the server then finds. Both hazards are pinned
 * here beside the rules that keep them from happening. The checks
 * read the write side, so a replica's stale answer cannot pass a
 * value that is already taken, and they never make the request
 * sticky; inside a transaction they join its session, where its own
 * uncommitted rows already count.
 *
 * The last cases boot the composed `live-app` with a Registration
 * module and drive both channels: a served form request answering 422,
 * and a spawned one-shot command settling with exit code 2.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket
 * or child process.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "validation_rules" });

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-database-live-validation-",
});

const APPLICATION_NAME = "voltis-live-validation";
const CHANNEL_APPLICATION_NAME = "voltis-live-validation-channels";
const APPLICATION_NAME_SQL = "select current_setting('application_name')";

// The keys the seed below hands out, restarted for every case.
const ADA_ID = 1;
const GRACE_ID = 2;
const LIVE_TEAM_ID = 1;
const ARCHIVED_TEAM_ID = 2;

const STORED_TOKEN = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";

// Values the columns below cannot hold, each as a caller could submit it.
const EMAIL_WITH_NUL = "nul\u0000byte@example.com";
const TOKEN_ONE_DIGIT_SHORT = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1";
const SEAT_PAST_INT4 = 2_147_483_648;
const SERIAL_PAST_INT8 = "9223372036854775808";

const teams = table("voltis_live_validation_teams", {
    id: idPrimaryKey(),
    name: text(),
    archivedAt: timestamptz(3).nullable(),
});

const members = table("voltis_live_validation_members", {
    id: idPrimaryKey(),
    email: text().unique(),
    handle: citext().unique(),
    teamId: foreignId(() => teams.id),
});

const profiles = table("voltis_live_validation_profiles", {
    id: idPrimaryKey(),
    memberId: foreignId(() => members.id).unique(),
});

const accounts = table("voltis_live_validation_accounts", {
    id: idPrimaryKey(),
    username: text(),
    ...softDeletes(),
}, {
    indexes: (t) => [
        index(t.username).unique().where(t.deletedAt.isNull()).name("voltis_live_validation_accounts_live_username_key"),
    ],
});

/**
 * A table with the softDeletes option, whose handles are unique across
 * every row, retired or not, as its full unique constraint has them.
 */
const handles = table("voltis_live_validation_handles", {
    id: idPrimaryKey(),
    handle: text().unique(),
    ...softDeletes(),
}, { softDeletes: true });

/** One column per value domain the value check judges. */
const samples = table("voltis_live_validation_samples", {
    id: idPrimaryKey(),
    token: uuid(),
    seat: integer(),
    serialNumber: bigint("serial_number"),
    wideNumber: bigint("wide_number").asNumber(),
});

type BoundManagerOptions = {
    /**
     * One per case that reads `pg_stat_activity`, so a backend another
     * case's manager is still closing never counts as this case's.
     */
    readonly applicationName?: string;

    /** Gives the connection a read side of its own, under this application name. */
    readonly readSideApplicationName?: string;
};

/**
 * Runs `work` with a live manager bound to the global slot — the rules
 * reach the database through `db()`, never through a connection handed
 * to them — and unbinds it before the manager shuts down.
 */
async function withBoundManager<ReturnType>(
    work: (connection: DatabaseConnection) => Promise<ReturnType>,
    options: BoundManagerOptions = {}
): Promise<ReturnType>
{
    ensureTestLoggerBootstrapped();

    const connectionOverrides = options.readSideApplicationName === undefined
        ? {}
        : { read: { applicationName: options.readSideApplicationName } };

    return await withLiveManager(
        harness,
        {
            applicationName: options.applicationName ?? APPLICATION_NAME,
            withEncryption: false,
            connectionOverrides: connectionOverrides,
        },
        async (connection, manager) => {
            setGlobalDatabaseManager(manager);

            try
            {
                return await work(connection);
            }
            finally
            {
                resetGlobalDatabaseManager();
            }
        }
    );
}

/**
 * The field errors one validation run reports — `{}` when every field
 * passed, so a passing check and a failing one read the same way.
 */
async function fieldErrorsOf(data: Record<string, unknown>, shape: SchemaShape): Promise<Record<string, string[]>>
{
    const result = await v.validateWithoutThrow(data, shape);

    return result.success ? {} : result.errors.all();
}

/**
 * The declared unique constraint over one column — a table without it
 * is a fixture mistake here, never a name to compare.
 */
function uniqueConstraintNameOver(definition: TableDefinition, columnName: string): string
{
    const declaredConstraint = definition.uniqueConstraints.find(
        (uniqueConstraint) => uniqueConstraint.columns.length === 1 && uniqueConstraint.columns[0]?.columnName === columnName
    );

    if (declaredConstraint === undefined)
    {
        throw new Error(`expected '${definition.name}' to declare a unique constraint over '${columnName}', but it declares none`);
    }

    return declaredConstraint.name;
}

/** The one index a table declares — a table without one is a fixture mistake here. */
function declaredIndexNameOf(definition: TableDefinition): string
{
    const [declaredIndex] = definition.indexes;

    if (declaredIndex === undefined)
    {
        throw new Error(`expected '${definition.name}' to declare an index, but it declares none`);
    }

    return declaredIndex.name;
}

/**
 * One spawned fixture process, for the one-shot command case. Both
 * pipes are pumped from the moment of spawn (a full pipe would block
 * the child's next write and read as a hang), every wait is bounded,
 * and a static registry lets the teardown guarantee no child outlives
 * its test.
 */
class SpawnedLiveApp
{
    private static readonly activeProcesses = new Set<SpawnedLiveApp>();

    private static readonly EXIT_WAIT_TIMEOUT_MS: number = 30_000;
    // After the exit or a SIGKILL only pipe draining remains, so the wait is tight.
    private static readonly DRAIN_WAIT_TIMEOUT_MS: number = 5_000;

    private readonly childProcess: Bun.Subprocess<"ignore", "pipe", "pipe">;
    private readonly pipesDrained: Promise<void>;
    private capturedStandardOutput: string = "";
    private capturedStandardError: string = "";

    private constructor(childProcess: Bun.Subprocess<"ignore", "pipe", "pipe">)
    {
        this.childProcess = childProcess;
        this.pipesDrained = Promise.all([
            this.pumpStream(childProcess.stdout, (text) => { this.capturedStandardOutput += text; }),
            this.pumpStream(childProcess.stderr, (text) => { this.capturedStandardError += text; }),
        ]).then(() => undefined);
    }

    /**
     * Spawn `bun main.ts <arguments…>` inside a composed live-app root.
     * The environment is hermetic (PATH/HOME/TMPDIR only) — the
     * composed root's own config files decide everything the child
     * boots, never an ambient shell variable.
     */
    public static start(composedRoot: string, commandArguments: readonly string[]): SpawnedLiveApp
    {
        const spawnEnvironment: Record<string, string> = {};

        for (const variableName of ["PATH", "HOME", "TMPDIR"])
        {
            const inheritedValue = Bun.env[variableName];

            if (inheritedValue !== undefined)
            {
                spawnEnvironment[variableName] = inheritedValue;
            }
        }

        const spawnedApp = new SpawnedLiveApp(Bun.spawn({
            cmd: ["bun", "main.ts", ...commandArguments],
            cwd: composedRoot,
            env: spawnEnvironment,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
        }));

        SpawnedLiveApp.activeProcesses.add(spawnedApp);

        return spawnedApp;
    }

    public standardOutput(): string
    {
        return this.capturedStandardOutput;
    }

    public standardError(): string
    {
        return this.capturedStandardError;
    }

    /**
     * Wait (bounded) for the child to exit WITHOUT any signal, then for
     * both pipes to drain, so every line it wrote is captured before a
     * case reads it.
     */
    public async waitForNaturalExit(): Promise<number>
    {
        const exitCode = await Promise.race([
            this.childProcess.exited,
            Bun.sleep(SpawnedLiveApp.EXIT_WAIT_TIMEOUT_MS).then(() => null),
        ]);

        if (exitCode === null)
        {
            this.childProcess.kill("SIGKILL");
            await Promise.race([this.childProcess.exited, Bun.sleep(SpawnedLiveApp.DRAIN_WAIT_TIMEOUT_MS)]);

            throw new Error(
                `The spawned app (pid ${this.childProcess.pid}) did not exit within `
                + `${SpawnedLiveApp.EXIT_WAIT_TIMEOUT_MS}ms with no signal sent — SIGKILLed. ${this.describeCapturedOutput()}`
            );
        }

        await Promise.race([this.pipesDrained, Bun.sleep(SpawnedLiveApp.DRAIN_WAIT_TIMEOUT_MS)]);
        SpawnedLiveApp.activeProcesses.delete(this);

        return exitCode;
    }

    /** SIGKILL every child a case left running — the teardown backstop. */
    public static async killAll(): Promise<void>
    {
        const survivors = [...SpawnedLiveApp.activeProcesses];
        SpawnedLiveApp.activeProcesses.clear();

        for (const survivor of survivors)
        {
            if (survivor.childProcess.killed === false)
            {
                survivor.childProcess.kill("SIGKILL");
            }
        }

        await Promise.all(survivors.map(async (survivor) => {
            await Promise.race([survivor.childProcess.exited, Bun.sleep(SpawnedLiveApp.DRAIN_WAIT_TIMEOUT_MS)]);
        }));
    }

    private async pumpStream(stream: ReadableStream<Uint8Array>, appendText: (text: string) => void): Promise<void>
    {
        const decoder = new TextDecoder();

        for await (const chunk of stream)
        {
            appendText(decoder.decode(chunk, { stream: true }));
        }

        appendText(decoder.decode());
    }

    private describeCapturedOutput(): string
    {
        return `stdout:\n${this.capturedStandardOutput}\nstderr:\n${this.capturedStandardError}`;
    }
}

/** Every application a case booted in-process, so teardown is guaranteed even when one fails midway. */
const applicationsAwaitingTeardown = new Set<Application>();

/** The Registration module's files, composed into the live app at the paths they are committed under. */
const REGISTRATION_MODULE_FILES: readonly string[] = [
    "modules/Registration/RegistrationModule.ts",
    "modules/Registration/Infrastructure/Persistence/Schema/MembersTable.ts",
    "modules/Registration/Infrastructure/Persistence/Schema/TeamsTable.ts",
    "modules/Registration/Interface/Commands/RegisterMemberCommand.ts",
    "modules/Registration/Interface/Requests/RegisterMemberRequest.ts",
    "modules/Registration/Interface/Routes/registration.routes.ts",
];

function databaseConfigSource(databaseConfig: DatabaseConfigShape): string
{
    return "// Composed over `live-app` as `config/database.ts` (generated from the live harness coordinates).\n"
        + "import type { DatabaseConfigShape } from \"@voltis/modules/Database/Config/DatabaseConfig\";\n\n"
        + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`;
}

/** The live app with the Registration module composed in, over the harness's own coordinates. */
async function composeRegistrationApp(): Promise<string>
{
    const moduleOverrides = Object.fromEntries(REGISTRATION_MODULE_FILES.map((relativePath) => [
        relativePath,
        { copyFrom: fileURLToPath(new URL(`../fixtures/live-app/overrides/${relativePath}`, import.meta.url)) },
    ]));

    return await composer.compose("live-app", {
        "config/database.ts": {
            inlineSource: databaseConfigSource({
                default: "primary",
                bootCheck: "off",
                connections: { primary: harness.connectionConfigEntry({ applicationName: CHANNEL_APPLICATION_NAME }) },
            }),
        },
        ...moduleOverrides,
    });
}

async function postRegistration(application: Application, payload: Record<string, unknown>): Promise<Response>
{
    return await fetch(`${application.serverUrl.replace(/\/$/u, "")}/registration/members`, {
        method: "POST",
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    // The harness's reset drops `public` and every extension installed
    // in it, so citext is created afresh after each start.
    await harness.adminExecuteRaw("create extension if not exists citext schema public");
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_validation_teams (
            id bigint generated always as identity primary key,
            name text not null,
            archived_at timestamptz(3) null
        );
        create table voltis_live_validation_members (
            id bigint generated always as identity primary key,
            email text not null unique,
            handle citext not null unique,
            team_id bigint not null references voltis_live_validation_teams (id)
        );
        create table voltis_live_validation_profiles (
            id bigint generated always as identity primary key,
            member_id bigint not null unique references voltis_live_validation_members (id)
        );
        create table voltis_live_validation_accounts (
            id bigint generated always as identity primary key,
            username text not null,
            deleted_at timestamptz(3) null
        );
        create unique index voltis_live_validation_accounts_live_username_key
            on voltis_live_validation_accounts (username) where deleted_at is null;
        create table voltis_live_validation_handles (
            id bigint generated always as identity primary key,
            handle text not null,
            deleted_at timestamptz(3) null,
            constraint ${uniqueConstraintNameOver(handles.$definition, "handle")} unique (handle)
        );
        create table voltis_live_validation_samples (
            id bigint generated always as identity primary key,
            token uuid not null,
            seat integer not null,
            serial_number bigint not null,
            wide_number bigint not null
        );
        create table voltis_live_validation_app_teams (
            id bigint generated always as identity primary key,
            name text not null
        );
        create table voltis_live_validation_app_members (
            id bigint generated always as identity primary key,
            email text not null unique,
            team_id bigint not null references voltis_live_validation_app_teams (id)
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    // Each case owns the tables outright — and the identities, so the
    // keys named at the top of the file are the ones every case sees.
    await harness.adminExecuteRaw(`
        truncate
            voltis_live_validation_profiles,
            voltis_live_validation_members,
            voltis_live_validation_teams,
            voltis_live_validation_accounts,
            voltis_live_validation_handles,
            voltis_live_validation_samples,
            voltis_live_validation_app_members,
            voltis_live_validation_app_teams
        restart identity cascade;
        insert into voltis_live_validation_teams (name, archived_at) values ('core', null), ('legacy', now());
        insert into voltis_live_validation_members (email, handle, team_id) values
            ('ada@example.com', 'AdaLovelace', 1),
            ('grace@example.com', 'GraceHopper', 1);
        insert into voltis_live_validation_profiles (member_id) values (2);
        insert into voltis_live_validation_accounts (username, deleted_at) values ('ada', now());
        insert into voltis_live_validation_handles (handle, deleted_at) values ('ada', null), ('bob', now());
        insert into voltis_live_validation_samples (token, seat, serial_number, wide_number)
            values ('${STORED_TOKEN}', 2147483647, 9223372036854775807, 9007199254740992);
        insert into voltis_live_validation_app_teams (name) values ('core');
        insert into voltis_live_validation_app_members (email, team_id) values ('taken@example.com', 1);
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_validation_profiles;
            drop table if exists voltis_live_validation_members;
            drop table if exists voltis_live_validation_teams;
            drop table if exists voltis_live_validation_accounts;
            drop table if exists voltis_live_validation_handles;
            drop table if exists voltis_live_validation_samples;
            drop table if exists voltis_live_validation_app_members;
            drop table if exists voltis_live_validation_app_teams;
        `);
    }

    resetGlobalDatabaseManager();
    await harness.stop();
});

describe("database validation rules against Postgres", () => {
    describe("unique() and exists() on a text column", () => {
        liveTest("unique() passes an email no row holds and fails one a row holds; exists() answers the other way round", async () => {
            const outcomes = await withBoundManager(async () => ({
                uniqueFree: await fieldErrorsOf({ email: "new@example.com" }, { email: v.string().unique(members.email) }),
                uniqueTaken: await fieldErrorsOf({ email: "ada@example.com" }, { email: v.string().unique(members.email) }),
                existsPresent: await fieldErrorsOf({ email: "ada@example.com" }, { email: v.string().exists(members.email) }),
                existsAbsent: await fieldErrorsOf({ email: "nobody@example.com" }, { email: v.string().exists(members.email) }),
            }));

            expect(outcomes).toEqual({
                uniqueFree: {},
                uniqueTaken: { email: ["The email has already been taken."] },
                existsPresent: {},
                existsAbsent: { email: ["The selected email is invalid."] },
            });
        });
    });

    describe("unique() and exists() on an idPrimaryKey() / foreignId() pair", () => {
        liveTest("one number chain checks both: the member must exist, and must not already own a profile", async () => {
            // Ada has no profile, Grace has one, and no member 99 exists.
            const profileMemberShape = (): SchemaShape => ({
                memberId: v.number().exists(members.id).unique(profiles.memberId),
            });

            const outcomes = await withBoundManager(async () => ({
                memberWithoutProfile: await fieldErrorsOf({ memberId: ADA_ID }, profileMemberShape()),
                memberWithProfile: await fieldErrorsOf({ memberId: GRACE_ID }, profileMemberShape()),
                unknownMember: await fieldErrorsOf({ memberId: 99 }, profileMemberShape()),
            }));

            expect(outcomes).toEqual({
                memberWithoutProfile: {},
                memberWithProfile: { memberId: ["The member id has already been taken."] },
                unknownMember: { memberId: ["The selected member id is invalid."] },
            });
        });
    });

    describe("the ignore option", () => {
        liveTest("the row being updated keeps its own email free, while another row holding an email still makes it taken", async () => {
            const outcomes = await withBoundManager(async () => ({
                ownEmail: await fieldErrorsOf(
                    { email: "ada@example.com" },
                    { email: v.string().unique(members.email, { ignore: ADA_ID }) }
                ),
                anotherMembersEmail: await fieldErrorsOf(
                    { email: "grace@example.com" },
                    { email: v.string().unique(members.email, { ignore: ADA_ID }) }
                ),
                ownEmailWithoutIgnore: await fieldErrorsOf(
                    { email: "ada@example.com" },
                    { email: v.string().unique(members.email) }
                ),
            }));

            // The last outcome is the control: without the option, the
            // updated row's own email is taken — so the first pass came
            // from ignore, not from an empty check.
            expect(outcomes).toEqual({
                ownEmail: {},
                anotherMembersEmail: { email: ["The email has already been taken."] },
                ownEmailWithoutIgnore: { email: ["The email has already been taken."] },
            });
        });
    });

    describe("the where option", () => {
        liveTest("scoped like the partial unique index, a soft-deleted account leaves its username free — and the index gives the insert the same answer", async () => {
            const liveUsernameShape = (): SchemaShape => ({
                username: v.string().unique(accounts.username, { where: accounts.deletedAt.isNull() }),
            });

            const outcomes = await withBoundManager(async (connection) => {
                const beforeLiveAccount = await fieldErrorsOf({ username: "ada" }, liveUsernameShape());
                const unscoped = await fieldErrorsOf({ username: "ada" }, { username: v.string().unique(accounts.username) });

                // The index agrees with the scoped rule: a live "ada"
                // beside the soft-deleted one is accepted…
                await connection.insert(accounts).values({ username: "ada" }).execute();

                const afterLiveAccount = await fieldErrorsOf({ username: "ada" }, liveUsernameShape());

                // …and a second live "ada" is refused by the index under
                // its own name — the answer the scoped rule now gives.
                const duplicateInsert = await FailureCapture.rejection(
                    () => connection.insert(accounts).values({ username: "ada" }).execute()
                );

                return { beforeLiveAccount, unscoped, afterLiveAccount, duplicateInsert };
            });

            expect(outcomes.beforeLiveAccount).toEqual({});
            expect(outcomes.unscoped).toEqual({ username: ["The username has already been taken."] });
            expect(outcomes.afterLiveAccount).toEqual({ username: ["The username has already been taken."] });
            expect(outcomes.duplicateInsert).toBeInstanceOf(UniqueViolationError);
            expect((outcomes.duplicateInsert as UniqueViolationError).constraintName).toBe(declaredIndexNameOf(accounts.$definition));
        });

        liveTest("exists() scoped to live teams refuses an archived team and accepts a live one", async () => {
            const liveTeamShape = (): SchemaShape => ({
                teamId: v.number().exists(teams.id, { where: teams.archivedAt.isNull() }),
            });

            const outcomes = await withBoundManager(async () => ({
                liveTeam: await fieldErrorsOf({ teamId: LIVE_TEAM_ID }, liveTeamShape()),
                archivedTeam: await fieldErrorsOf({ teamId: ARCHIVED_TEAM_ID }, liveTeamShape()),
                archivedTeamUnscoped: await fieldErrorsOf({ teamId: ARCHIVED_TEAM_ID }, { teamId: v.number().exists(teams.id) }),
            }));

            expect(outcomes).toEqual({
                liveTeam: {},
                archivedTeam: { teamId: ["The selected team id is invalid."] },
                archivedTeamUnscoped: {},
            });
        });
    });

    describe("a table with the softDeletes option", () => {
        liveTest("unique() counts a retired row, as the table's unique constraint does, while exists() leaves it out, since a retired row is gone", async () => {
            const outcomes = await withBoundManager(async (connection) => ({
                uniqueRetired: await fieldErrorsOf({ handle: "bob" }, { handle: v.string().unique(handles.handle) }),
                uniqueFree: await fieldErrorsOf({ handle: "cat" }, { handle: v.string().unique(handles.handle) }),
                existsRetired: await fieldErrorsOf({ handle: "bob" }, { handle: v.string().exists(handles.handle) }),
                existsLive: await fieldErrorsOf({ handle: "ada" }, { handle: v.string().exists(handles.handle) }),
                insertRetired: await FailureCapture.rejection(() => connection.insert(handles).values({ handle: "bob" }).execute()),
            }));

            expect([outcomes.uniqueRetired, outcomes.uniqueFree, outcomes.existsRetired, outcomes.existsLive]).toEqual([
                { handle: ["The handle has already been taken."] },
                {},
                { handle: ["The selected handle is invalid."] },
                {},
            ]);
            // The control: the server refuses the retired handle too.
            expect(outcomes.insertRetired).toBeInstanceOf(UniqueViolationError);
            expect((outcomes.insertRetired as UniqueViolationError).constraintName).toBe(uniqueConstraintNameOver(handles.$definition, "handle"));
        });
    });

    describe("case and the column's own comparison", () => {
        liveTest("on a citext column a differently-cased handle is taken and present — the answer its unique constraint gives an insert", async () => {
            const outcomes = await withBoundManager(async (connection) => ({
                uniqueLowerCase: await fieldErrorsOf({ handle: "adalovelace" }, { handle: v.string().unique(members.handle) }),
                existsUpperCase: await fieldErrorsOf({ handle: "ADALOVELACE" }, { handle: v.string().exists(members.handle) }),
                insertLowerCase: await FailureCapture.rejection(
                    () => connection.insert(members).values({ email: "other@example.com", handle: "adalovelace", teamId: LIVE_TEAM_ID }).execute()
                ),
            }));

            expect(outcomes.uniqueLowerCase).toEqual({ handle: ["The handle has already been taken."] });
            expect(outcomes.existsUpperCase).toEqual({});
            expect(outcomes.insertLowerCase).toBeInstanceOf(UniqueViolationError);
            expect((outcomes.insertLowerCase as UniqueViolationError).constraintName)
                .toBe(uniqueConstraintNameOver(members.$definition, "handle"));
        });

        liveTest("on a plain text column the comparison is exact: a differently-cased email is neither taken nor present", async () => {
            const outcomes = await withBoundManager(async () => ({
                uniqueUpperCase: await fieldErrorsOf({ email: "ADA@example.com" }, { email: v.string().unique(members.email) }),
                existsMixedCase: await fieldErrorsOf({ email: "Ada@Example.com" }, { email: v.string().exists(members.email) }),
            }));

            expect(outcomes).toEqual({
                uniqueUpperCase: {},
                existsMixedCase: { email: ["The selected email is invalid."] },
            });
        });
    });

    describe("where the checks run", () => {
        liveTest("on a read/write split the checks run on the WRITE side — the read side is never asked for a connection", async () => {
            const writeSideApplicationName = "voltis-live-validation-split-write";
            const readSideApplicationName = "voltis-live-validation-split-read";

            const observed = await withBoundManager(async () => {
                const errors = await fieldErrorsOf(
                    { email: "ada@example.com", memberId: 99 },
                    { email: v.string().unique(members.email), memberId: v.number().exists(members.id) }
                );

                return {
                    errors,
                    readSide: await backendStates(harness, readSideApplicationName),
                    writeSide: await backendStates(harness, writeSideApplicationName),
                };
            }, { applicationName: writeSideApplicationName, readSideApplicationName: readSideApplicationName });

            // Both checks answered, so both queries ran — on the write
            // side, where a replica's lag cannot pass a taken value.
            expect(observed.errors).toEqual({
                email: ["The email has already been taken."],
                memberId: ["The selected member id is invalid."],
            });
            expect(observed.readSide).toEqual([]);
            expect(observed.writeSide).not.toHaveLength(0);

            for (const writeBackend of observed.writeSide)
            {
                expect(writeBackend.query).toStartWith("select exists (select");
            }
        });

        liveTest("a check never makes the request sticky: the frame's plain reads ride the read side before it and after it", async () => {
            const writeSideApplicationName = "voltis-live-validation-sticky-write";
            const readSideApplicationName = "voltis-live-validation-sticky-read";

            const observed = await withBoundManager(async () => await runInTestRequestScope(async () => {
                const readBeforeCheck = await db().scalar(APPLICATION_NAME_SQL);
                const errors = await fieldErrorsOf({ email: "ada@example.com" }, { email: v.string().unique(members.email) });
                const readAfterCheck = await db().scalar(APPLICATION_NAME_SQL);

                // The control: the frame's sticky state is live — a
                // write DOES move its later plain reads to the write side.
                await db().insert(members).values({ email: "sticky@example.com", handle: "Sticky", teamId: LIVE_TEAM_ID }).execute();

                const readAfterWrite = await db().scalar(APPLICATION_NAME_SQL);

                return { readBeforeCheck, errors, readAfterCheck, readAfterWrite };
            }), { applicationName: writeSideApplicationName, readSideApplicationName: readSideApplicationName });

            expect(observed).toEqual({
                readBeforeCheck: readSideApplicationName,
                errors: { email: ["The email has already been taken."] },
                readAfterCheck: readSideApplicationName,
                readAfterWrite: writeSideApplicationName,
            });
        });
    });

    describe("inside a transaction", () => {
        liveTest("a check joins the transaction's own session: a row it inserted, still uncommitted, already makes the email taken", async () => {
            const insideView = await withBoundManager(async () => await db().transaction(async (transaction) => {
                await transaction.insert(members).values({ email: "fresh@example.com", handle: "Fresh", teamId: LIVE_TEAM_ID }).execute();

                return {
                    errors: await fieldErrorsOf({ email: "fresh@example.com" }, { email: v.string().unique(members.email) }),
                    rowsVisibleToOtherSessions: (await harness.adminExecute(
                        "select count(*)::int as total from voltis_live_validation_members where email = $1",
                        ["fresh@example.com"]
                    )).rows,
                    writePool: db().stats().write,
                };
            }));

            // No other session can see the row yet, so only the
            // transaction's own session could have found it.
            expect(insideView.rowsVisibleToOtherSessions).toEqual([{ total: 0 }]);
            expect(insideView.errors).toEqual({ email: ["The email has already been taken."] });

            // One connection, held by the transaction: the check never
            // asked the pool for a second session.
            expect(insideView.writePool).toMatchObject({ createdTotal: 1, inUse: 1 });
        });

        liveTest("values the columns cannot hold fail their fields under type, send the server nothing, and the transaction still commits", async () => {
            const applicationName = "voltis-live-validation-trx-domain";

            const insideView = await withBoundManager(async () => await db().transaction(async (transaction) => {
                const insert = transaction.insert(members).values({ email: "kept@example.com", handle: "Kept", teamId: LIVE_TEAM_ID });

                await insert.execute();

                const errors = await fieldErrorsOf(
                    {
                        email: EMAIL_WITH_NUL,
                        handle: "ada\uD800",
                        token: TOKEN_ONE_DIGIT_SHORT,
                        seat: SEAT_PAST_INT4,
                        serialNumber: SERIAL_PAST_INT8,
                        memberId: 1.5,
                        wideNumber: Number.MAX_SAFE_INTEGER + 1,
                    },
                    {
                        email: v.string().unique(members.email),
                        handle: v.string().exists(members.handle),
                        token: v.string().exists(samples.token),
                        seat: v.number().unique(samples.seat),
                        serialNumber: v.string().exists(samples.serialNumber),
                        memberId: v.number().exists(members.id),
                        wideNumber: v.number().exists(samples.wideNumber),
                    }
                );

                return {
                    errors,
                    insertText: insert.toSql().text,
                    sessionStatements: (await backendStates(harness, applicationName)).map((backend) => backend.query),
                };
            }), { applicationName: applicationName });

            expect(insideView.errors).toEqual({
                email: ["The email is invalid."],
                handle: ["The handle is invalid."],
                token: ["The token is invalid."],
                seat: ["The seat is invalid."],
                serialNumber: ["The serial number is invalid."],
                memberId: ["The member id is invalid."],
                wideNumber: ["The wide number is invalid."],
            });

            // The transaction's one session still reports the insert as
            // its last statement: not one of the checks reached it.
            expect(insideView.sessionStatements).toEqual([insideView.insertText]);

            const committed = await harness.adminExecute(
                "select email from voltis_live_validation_members where email = $1",
                ["kept@example.com"]
            );

            expect(committed.rows).toEqual([{ email: "kept@example.com" }]);
        });
    });

    describe("the value check against the server's own input rules", () => {
        liveTest.each([
            ["a NUL character in a text value", "22021", async (connection: DatabaseConnection): Promise<unknown> =>
                await connection.from(members).where(members.email.eq(EMAIL_WITH_NUL)).exists()],
            ["a uuid one hex digit short", "22P02", async (connection: DatabaseConnection): Promise<unknown> =>
                await connection.from(samples).where(samples.token.eq(TOKEN_ONE_DIGIT_SHORT)).exists()],
            ["an integer one past the int4 range", "22003", async (connection: DatabaseConnection): Promise<unknown> =>
                await connection.from(samples).where(samples.seat.eq(SEAT_PAST_INT4)).exists()],
            ["a decimal string one past the int8 range", "22003", async (connection: DatabaseConnection): Promise<unknown> =>
                await connection.from(samples).where(samples.serialNumber.eq(SERIAL_PAST_INT8)).exists()],
            ["a fraction compared with an int8 key", "22P02", async (connection: DatabaseConnection): Promise<unknown> =>
                await connection.from(members).where(members.id.eq(1.5)).exists()],
        ])("%s, compared the way a check would ask, is refused by the server itself as %s", async (_label, sqlState, compare) => {
            // The premise of the value check: each of these, sent, would
            // fail the statement — and inside a transaction, doom it.
            const rejection = await withBoundManager(async (connection) => await FailureCapture.rejection(() => compare(connection)));

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe(sqlState);
        });

        liveTest("an integer past Number.MAX_SAFE_INTEGER already names its rounded neighbour — the server would find that row, so the check refuses it", async () => {
            // 9007199254740993 cannot be a JavaScript number: parsed from
            // a JSON body it arrives as 9007199254740992, the stored value.
            const submitted = JSON.parse("9007199254740993") as number;

            const outcomes = await withBoundManager(async (connection) => ({
                serverFindsTheNeighbour: await connection.from(samples).where(samples.wideNumber.eq(submitted)).exists(),
                errors: await fieldErrorsOf({ wideNumber: submitted }, { wideNumber: v.number().exists(samples.wideNumber) }),
            }));

            expect(outcomes.serverFindsTheNeighbour).toBe(true);
            expect(outcomes.errors).toEqual({ wideNumber: ["The wide number is invalid."] });
        });

        liveTest("values at the edge of each domain pass the check and reach the server, which answers every one of them", async () => {
            // The stored sample holds the int4 and int8 maximums and the
            // canonical uuid. A present value passes exists(); an absent
            // one fails with the rule's own message — only a query the
            // server answered can say either.
            const errors = await withBoundManager(async () => await fieldErrorsOf(
                {
                    seatAtMaximum: 2_147_483_647,
                    seatAtMinimum: -2_147_483_648,
                    serialAtMaximum: "9223372036854775807",
                    serialAtMinimum: "-9223372036854775808",
                    tokenInBraces: `{${STORED_TOKEN}}`,
                    tokenInUpperCase: STORED_TOKEN.toUpperCase(),
                    tokenWithoutHyphens: STORED_TOKEN.replaceAll("-", ""),
                    tokenHyphenatedEveryFourDigits: STORED_TOKEN.replaceAll("-", "").replace(/(.{4})(?!$)/gu, "$1-"),
                },
                {
                    seatAtMaximum: v.number().exists(samples.seat),
                    seatAtMinimum: v.number().exists(samples.seat),
                    serialAtMaximum: v.string().exists(samples.serialNumber),
                    serialAtMinimum: v.string().exists(samples.serialNumber),
                    tokenInBraces: v.string().exists(samples.token),
                    tokenInUpperCase: v.string().exists(samples.token),
                    tokenWithoutHyphens: v.string().exists(samples.token),
                    tokenHyphenatedEveryFourDigits: v.string().exists(samples.token),
                }
            ));

            expect(errors).toEqual({
                seatAtMinimum: ["The selected seat at minimum is invalid."],
                serialAtMinimum: ["The selected serial at minimum is invalid."],
            });
        });
    });

    describe("through the channels of a booted application", () => {
        beforeEach(() => {
            resetFrameworkGlobals();
        });

        // Hook registration order is teardown order: children die first
        // (they run from composed roots), in-process apps settle second,
        // roots are removed third, and the globals sweep runs last.
        afterEach(async () => {
            await SpawnedLiveApp.killAll();
        });

        afterEach(async () => {
            const pendingTeardowns = [...applicationsAwaitingTeardown].map(
                (application) => application.shutdown()
            );

            applicationsAwaitingTeardown.clear();
            await Promise.all(pendingTeardowns);
        });

        afterEach(async () => {
            await FixtureComposer.removeAll();
        });

        afterEach(() => {
            resetFrameworkGlobals();
        });

        liveTest("a served form request answers a JSON client 422 with each database rule's field error, and 201 once the email is free and the team exists", async () => {
            const application = new Application({ basePath: await composeRegistrationApp() });
            applicationsAwaitingTeardown.add(application);

            // Phase 1 of the logger bootstrap is console-only; silence it
            // so the boot's narrative stays out of the runner output.
            getGlobalLogger().setLevel(LogLevel.SILENT);

            await application.boot();
            application.run();

            const refused = await postRegistration(application, { email: "taken@example.com", teamId: 999 });

            expect(refused.status).toBe(422);
            expect(await refused.json()).toEqual({
                code: "validation_failed",
                message: "422 The given data was invalid.",
                errors: {
                    email: ["The email has already been taken."],
                    teamId: ["The selected team id is invalid."],
                },
            });

            const accepted = await postRegistration(application, { email: "fresh@example.com", teamId: 1 });

            expect(accepted.status).toBe(201);
            expect(await accepted.json()).toEqual({ registered: "fresh@example.com" });

            const stored = await harness.adminExecute("select email from voltis_live_validation_app_members order by id");

            expect(stored.rows).toEqual([{ email: "taken@example.com" }, { email: "fresh@example.com" }]);
        }, 20_000);

        liveTest("a one-shot command whose declared validation fails a database rule settles with exit code 2, the field errors on stderr, and handle() never run", async () => {
            const spawnedApp = SpawnedLiveApp.start(await composeRegistrationApp(), ["member:register", "taken@example.com", "999"]);

            // The fixture's entry reports the command's exit code on its
            // marker line and never passes it to process.exit(), so the
            // process itself still ends on its own: the checks'
            // connections drained like any other.
            expect(await spawnedApp.waitForNaturalExit()).toBe(0);
            expect(spawnedApp.standardOutput()).toContain("LIVE_APP_COMMAND_SETTLED:2");
            expect(spawnedApp.standardOutput()).not.toContain("MEMBER_REGISTERED");
            expect(spawnedApp.standardError()).toContain("Invalid input:");
            expect(spawnedApp.standardError()).toContain("email: The email has already been taken.");
            expect(spawnedApp.standardError()).toContain("team: The selected team is invalid.");

            const stored = await harness.adminExecute("select email from voltis_live_validation_app_members");

            expect(stored.rows).toEqual([{ email: "taken@example.com" }]);
        }, 45_000);
    });
});
