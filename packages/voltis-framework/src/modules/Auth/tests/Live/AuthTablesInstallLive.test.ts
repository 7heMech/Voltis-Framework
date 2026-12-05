import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Auth } from "@voltis/modules/Auth/Auth";
import { AuthInstallationGap } from "@voltis/modules/Auth/Enums/AuthInstallationGap";
import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthTableMismatchError } from "@voltis/modules/Auth/Errors/AuthTableMismatchError";
import type { AuthTableInstallReport } from "@voltis/modules/Auth/Types/AuthTableInstallReport";
import type { AuthTableKey } from "@voltis/modules/Auth/Types/AuthTableKey";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { Application } from "@voltis/modules/System/Application";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";

/**
 * `auth:install-tables` against real Postgres, and the two inspectors
 * that read whether its tables, and the session's, are there. The
 * default suite judges the install over a fake catalogue; only a real
 * database shows that the tables it creates are the ones every auth
 * statement reads and writes: the users table for each shape an app
 * declares (a `bigint` key, with soft deletes or without, and a uuid
 * key), each table of links and codes with a `user_id` of the key's
 * type whose rows go with their user's row, and the key and the
 * sessions-invalidated stamp filled by the database.
 *
 * It also pins what the install refuses, by the catalogue's own
 * answers: a table of another shape under any of the four names, a
 * view, and a users table declared in a schema of its own, each
 * leaving every table as it was and creating none of the four. A
 * second run creates nothing and changes nothing, and a run with some
 * tables there creates the rest. The inspectors are read against an
 * absent table, an installed one and one of another shape, and the
 * command is run as a process, as an operator runs it.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_tables_install" });

/** Where the composed app keeps its users table's declaration, which a case's variant of the table replaces. */
const USERS_TABLE_DECLARATION_PATH: string = "modules/AuthProbe/Infrastructure/Persistence/Schema/UsersTable.ts";

/** auth's four tables, by the names the live fixture gives them, in the order the install creates them. */
const AUTH_TABLE_NAMES: readonly string[] = ["users", "reset_tokens", "magic_login_links", "email_verification_codes"];

/** The command the install's refusals and gaps name. */
const INSTALL_COMMAND: string = "bun voltis auth:install-tables";

/** How long a run of a command as a process may take to exit: a boot from source and the command. */
const COMMAND_EXIT_TIMEOUT_MS: number = 30_000;

/** Room for the app's boot in this process and the case's own reads, beside a command's wait. */
const BOOT_AND_READS_MS: number = 15_000;

/** The time a case that runs one command as a process may take. */
const ONE_COMMAND_CASE_TIMEOUT_MS: number = COMMAND_EXIT_TIMEOUT_MS + BOOT_AND_READS_MS;

/** A form of the users table an app declares, with the files that put it in the composed app. */
type UsersTableForm = {
    readonly overrides: FixtureOverrides;
    readonly keyType: "bigint" | "uuid";
    readonly hasSoftDeletes: boolean;
};

/** The composed app, booted in this process. */
type BootedInstallApp = {
    readonly composedRoot: string;
    readonly application: Application;
};

/** A table of another shape planted under one of auth's names, and what the install's refusal of it names. */
type PlantedTable = {
    readonly tableKey: AuthTableKey;
    readonly tableName: string;
    readonly plantSql: string;
    readonly missingColumns: readonly string[];

    /** A phrase only this table's refusal holds. */
    readonly refusalPhrase: string;
};

/** A variant of one of the fixture's files, committed in the install cases' own folder. */
function variantOverride(fileName: string): { readonly copyFrom: string }
{
    return { copyFrom: LiveApp.overridePath(`modules/InstallProbe/${fileName}`, AuthLiveApp.OVERRIDES_BASE) };
}

/** The fixture's own users table: a `bigint` key with soft deletes, as both shipped apps declare theirs. */
const BIGINT_WITH_SOFT_DELETES: UsersTableForm = { overrides: {}, keyType: "bigint", hasSoftDeletes: true };

const BIGINT_KEY: UsersTableForm = {
    overrides: { [USERS_TABLE_DECLARATION_PATH]: variantOverride("users-table-bigint-key.ts") },
    keyType: "bigint",
    hasSoftDeletes: false,
};

const UUID_KEY: UsersTableForm = {
    overrides: {
        [USERS_TABLE_DECLARATION_PATH]: variantOverride("users-table-uuid-key.ts"),
        "config/session.ts": variantOverride("session-uuid-user-ids.ts"),
    },
    keyType: "uuid",
    hasSoftDeletes: false,
};

/** Each form of the users table, named as a case's title names it. */
const USERS_TABLE_FORMS: readonly (readonly [string, UsersTableForm])[] = [
    ["a bigint key with soft deletes", BIGINT_WITH_SOFT_DELETES],
    ["a bigint key", BIGINT_KEY],
    ["a uuid key", UUID_KEY],
];

/** The columns of a table of links that refers to a `bigint` key, but for `user_id`, written in Postgres's own words. */
const LINK_COLUMNS_SQL: string =
    "email text not null, token_hash text not null, expires_at timestamptz(3) not null, created_at timestamptz(3) not null default now()";

const CODE_COLUMNS_SQL: string =
    "purpose text not null, email text, code_hash text, failed_attempts integer not null default 0, expires_at timestamptz(3), " +
    "send_failed_at timestamptz(3), created_at timestamptz(3) not null default now()";

/**
 * Each table of another shape the install must refuse, against the
 * fixture's users table (a `bigint` key with soft deletes): one lacking
 * columns and one whose user id is of another type, under each of the
 * four names, and a view under the users table's.
 */
const PLANTED_TABLES: readonly (readonly [string, PlantedTable])[] = [
    ["a users table lacking the framework's columns", {
        tableKey: "users",
        tableName: "users",
        plantSql: `create table ${harness.qualifiedName("users")} (id bigint primary key, email text not null)`,
        missingColumns: ["password_hash", "email_verified_at", "sessions_invalidated_stamp", "created_at", "updated_at", "deleted_at"],
        refusalPhrase: "it lacks the columns password_hash, email_verified_at, sessions_invalidated_stamp, created_at, updated_at, deleted_at",
    }],
    ["a users table whose key is a uuid where the declaration gives a bigint", {
        tableKey: "users",
        tableName: "users",
        plantSql: `create table ${harness.qualifiedName("users")} (id uuid primary key, email text not null, password_hash text, ` +
            "email_verified_at timestamptz(3), sessions_invalidated_stamp text not null default gen_random_uuid()::text, " +
            "created_at timestamptz(3) not null default now(), updated_at timestamptz(3) not null default now(), deleted_at timestamptz(3))",
        missingColumns: [],
        refusalPhrase: "its id column has the type 'uuid', where the table's declaration gives it 'bigint'",
    }],
    ["a view under the users table's name", {
        tableKey: "users",
        tableName: "users",
        plantSql: `create view ${harness.qualifiedName("users")} as select 1::bigint as id`,
        missingColumns: [],
        refusalPhrase: "it is a view, not a table",
    }],
    ["a reset links table lacking columns", {
        tableKey: "resetTokens",
        tableName: "reset_tokens",
        plantSql: `create table ${harness.qualifiedName("reset_tokens")} (id uuid primary key)`,
        missingColumns: ["user_id", "email", "token_hash", "expires_at", "created_at"],
        refusalPhrase: "auth.passwords.table",
    }],
    ["a reset links table whose user_id is a uuid where the users table's key is a bigint", {
        tableKey: "resetTokens",
        tableName: "reset_tokens",
        plantSql: `create table ${harness.qualifiedName("reset_tokens")} (id uuid primary key, user_id uuid not null, ${LINK_COLUMNS_SQL})`,
        missingColumns: [],
        refusalPhrase: "its user_id column has the type 'uuid', where the users table's key is 'bigint'",
    }],
    ["a magic links table lacking columns", {
        tableKey: "magicLinks",
        tableName: "magic_login_links",
        plantSql: `create table ${harness.qualifiedName("magic_login_links")} (id uuid primary key)`,
        missingColumns: ["user_id", "email", "token_hash", "expires_at", "created_at"],
        refusalPhrase: "auth.magicLinks.table",
    }],
    ["a magic links table whose user_id is a uuid where the users table's key is a bigint", {
        tableKey: "magicLinks",
        tableName: "magic_login_links",
        plantSql: `create table ${harness.qualifiedName("magic_login_links")} (id uuid primary key, user_id uuid not null, ${LINK_COLUMNS_SQL})`,
        missingColumns: [],
        refusalPhrase: "its user_id column has the type 'uuid', where the users table's key is 'bigint'",
    }],
    ["a verification codes table lacking columns", {
        tableKey: "verificationCodes",
        tableName: "email_verification_codes",
        plantSql: `create table ${harness.qualifiedName("email_verification_codes")} (id uuid primary key)`,
        missingColumns: ["user_id", "purpose", "email", "code_hash", "failed_attempts", "expires_at", "send_failed_at", "created_at"],
        refusalPhrase: "auth.verification.table",
    }],
    ["a verification codes table whose user_id is a uuid where the users table's key is a bigint", {
        tableKey: "verificationCodes",
        tableName: "email_verification_codes",
        plantSql: `create table ${harness.qualifiedName("email_verification_codes")} (id uuid primary key, user_id uuid not null, ${CODE_COLUMNS_SQL})`,
        missingColumns: [],
        refusalPhrase: "its user_id column has the type 'uuid', where the users table's key is 'bigint'",
    }],
];

/**
 * Composes the live fixture with a case's own files over it, and boots
 * it in this process with none of the session's, the queue's or auth's
 * tables installed.
 */
async function bootWithoutTables(applicationName: string, overrides: FixtureOverrides = {}): Promise<BootedInstallApp>
{
    const app = await AuthLiveApp.compose(harness, { applicationName: applicationName, mailer: null, extraOverrides: overrides });

    return { composedRoot: app.composedRoot, application: await LiveApp.boot(app.composedRoot) };
}

/** Runs the install `auth:install-tables` runs, in this process, for the app booted last. */
async function installAuthTables(): Promise<AuthTableInstallReport>
{
    return await (await Auth.current().tableInstaller()).install();
}

/** The session's table installer of a booted app, as `session:install-table` reaches it. */
async function sessionTableInstallerOf(application: Application): Promise<Awaited<ReturnType<SessionManager["tableInstaller"]>>>
{
    // The container only uses the class as a lookup token, as the Session
    // module's own registration does.
    const sessions = await application.container.resolve(SessionManager as unknown as ServiceConstructor<SessionManager>);

    return await sessions.tableInstaller();
}

/** `tableName` in the test file's schema, as the install's report and the command's output name it. */
function reportedName(tableName: string): string
{
    return `${harness.schemaName}.${tableName}`;
}

/** Each column of `tableName` in the test file's schema, written as the install's SQL would declare it. */
async function columnsOf(tableName: string): Promise<readonly string[]>
{
    return (await harness.columnsOf(tableName)).map((column) => column.declaration);
}

/** Each foreign key of `tableName` in the test file's schema, as Postgres writes it back. */
async function foreignKeysOf(tableName: string): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = to_regclass($1) and contype = 'f' order by conname",
        [harness.qualifiedName(tableName)]
    );

    return result.rows.map((row) => String(row["definition"]));
}

/** The catalogue's id of each of auth's tables, which a dropped and re-created table would not keep. */
async function tableIdentities(): Promise<readonly string[]>
{
    const identities: string[] = [];

    for (const tableName of AUTH_TABLE_NAMES)
    {
        const result = await harness.adminExecute("select to_regclass($1)::oid::text as table_id", [harness.qualifiedName(tableName)]);

        identities.push(String(result.rows[0]?.["table_id"]));
    }

    return identities;
}

/** The names of the indexes on `tableName` in the test file's schema. */
async function indexesOf(tableName: string): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select indexname::text as name from pg_indexes where schemaname = $1 and tablename = $2 order by indexname",
        [harness.schemaName, tableName]
    );

    return result.rows.map((row) => String(row["name"]));
}

/** The users table's columns as the install creates them for `form`. */
function installedUsersColumns(form: UsersTableForm): readonly string[]
{
    const timestampColumn = "timestamp(3) with time zone";

    return [
        form.keyType === "uuid" ? "id uuid not null default uuidv7()" : "id bigint not null generated always as identity",
        "email citext not null",
        "password_hash text",
        `email_verified_at ${timestampColumn}`,
        "sessions_invalidated_stamp text not null default (gen_random_uuid())::text",
        `created_at ${timestampColumn} not null default now()`,
        `updated_at ${timestampColumn} not null default now()`,
        ...(form.hasSoftDeletes ? [`deleted_at ${timestampColumn}`] : []),
    ];
}

/** Adds a user with the admin connection's own SQL, as an app's import would, and answers the id the database gave it. */
async function insertUserByHand(emailAddress: string): Promise<string>
{
    const result = await harness.adminExecute(
        `insert into ${harness.qualifiedName("users")} (email) values ($1) returning id::text as id`,
        [emailAddress]
    );

    return String(result.rows[0]?.["id"]);
}

/** The number of rows `tableName` holds in the test file's schema. */
async function rowCountOf(tableName: string): Promise<number>
{
    const result = await harness.adminExecute(`select count(*)::int as row_count from ${harness.qualifiedName(tableName)}`);

    return Number(result.rows[0]?.["row_count"]);
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("auth:install-tables — the tables it creates, for each shape of users table", () =>
{
    LiveApp.installTeardown();

    liveTest.each(USERS_TABLE_FORMS)("for %s, it creates the four tables in the creation schema and names each with that schema", async (_label, form) =>
    {
        await bootWithoutTables("voltis-live-auth-install-four", form.overrides);

        const report = await installAuthTables();

        expect(report.createdTables).toEqual(AUTH_TABLE_NAMES.map(reportedName));
        expect(report.existingTables).toEqual([]);
        expect(report.usersTableName).toBe(reportedName("users"));
        expect(await harness.tablesInOwnSchema()).toEqual([...AUTH_TABLE_NAMES].sort());
    });

    liveTest.each(USERS_TABLE_FORMS)("for %s, the users table holds the framework's columns, the timestamps and only the soft-delete column the declaration asks for, with no column of the app's own", async (_label, form) =>
    {
        await bootWithoutTables("voltis-live-auth-install-users", form.overrides);
        await installAuthTables();

        expect(await columnsOf("users")).toEqual(installedUsersColumns(form));
    });

    liveTest.each(USERS_TABLE_FORMS)("for %s, each table of links and codes keeps its user's id in a column of the key's type, referring to the users table with a foreign key that deletes its rows with the user's row", async (_label, form) =>
    {
        await bootWithoutTables("voltis-live-auth-install-references", form.overrides);
        await installAuthTables();

        const timestampColumn = "timestamp(3) with time zone";
        const userIdColumn = `user_id ${form.keyType} not null`;
        const linkColumns = [
            "id uuid not null",
            userIdColumn,
            "email citext not null",
            "token_hash text not null",
            `expires_at ${timestampColumn} not null`,
            `created_at ${timestampColumn} not null default now()`,
        ];

        expect(await columnsOf("reset_tokens")).toEqual(linkColumns);
        expect(await columnsOf("magic_login_links")).toEqual(linkColumns);
        // The codes table holds a hash and never a code, and the four
        // columns that may hold nothing are those a change of address
        // waiting for its code, or a send that failed, leaves empty.
        expect(await columnsOf("email_verification_codes")).toEqual([
            "id uuid not null",
            userIdColumn,
            "purpose text not null",
            "email citext",
            "code_hash text",
            "failed_attempts integer not null default 0",
            `expires_at ${timestampColumn}`,
            `send_failed_at ${timestampColumn}`,
            `created_at ${timestampColumn} not null default now()`,
        ]);

        for (const tableName of AUTH_TABLE_NAMES.slice(1))
        {
            expect(await foreignKeysOf(tableName)).toEqual(["FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE"]);
        }
    });

    liveTest.each(USERS_TABLE_FORMS)("for %s, a user's links and codes go with the user's row, even when the app deletes the row with its own SQL", async (_label, form) =>
    {
        await bootWithoutTables("voltis-live-auth-install-cascade", form.overrides);
        await installAuthTables();

        const adaId = await insertUserByHand("ada@example.test");
        const graceId = await insertUserByHand("grace@example.test");

        for (const userId of [adaId, graceId])
        {
            for (const linksTable of ["reset_tokens", "magic_login_links"])
            {
                await harness.adminExecute(
                    `insert into ${harness.qualifiedName(linksTable)} (id, user_id, email, token_hash, expires_at) `
                    + "values (gen_random_uuid(), $1, 'ada@example.test', gen_random_uuid()::text, now() + interval '10 minutes')",
                    [userId]
                );
            }

            await harness.adminExecute(
                `insert into ${harness.qualifiedName("email_verification_codes")} (id, user_id, purpose, email, code_hash, expires_at) `
                + "values (gen_random_uuid(), $1, 'verify-current-address', 'ada@example.test', 'a hash', now() + interval '15 minutes')",
                [userId]
            );
        }

        await harness.adminExecute(`delete from ${harness.qualifiedName("users")} where id = $1`, [adaId]);

        for (const tableName of AUTH_TABLE_NAMES.slice(1))
        {
            const remaining = await harness.adminExecute(
                `select user_id::text as user_id from ${harness.qualifiedName(tableName)}`
            );

            expect(remaining.rows.map((row) => row["user_id"])).toEqual([graceId]);
        }
    });

    liveTest.each(USERS_TABLE_FORMS)("for %s, a row the app inserts with its own SQL is given its key and a sessions-invalidated stamp by the database, so no user is ever without a stamp", async (_label, form) =>
    {
        await bootWithoutTables("voltis-live-auth-install-stamp", form.overrides);
        await installAuthTables();

        await insertUserByHand("ada@example.test");
        await insertUserByHand("grace@example.test");

        const rows = (await harness.adminExecute(
            `select id::text as id, sessions_invalidated_stamp from ${harness.qualifiedName("users")} order by email`
        )).rows;
        const keyPattern = form.keyType === "uuid"
            ? /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
            : /^[1-9][0-9]*$/u;
        const stampPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

        expect(rows.map((row) => keyPattern.test(String(row["id"])))).toEqual([true, true]);
        expect(rows.map((row) => stampPattern.test(String(row["sessions_invalidated_stamp"])))).toEqual([true, true]);
        // Each user's stamp is their own, so replacing one ends nobody else's sessions.
        expect(rows[0]?.["sessions_invalidated_stamp"]).not.toBe(rows[1]?.["sessions_invalidated_stamp"]);
    });
});

describe("auth:install-tables — running it again", () =>
{
    LiveApp.installTeardown();

    liveTest("a second run creates nothing, says each table is already installed, and keeps every table and its rows as they were", async () =>
    {
        await bootWithoutTables("voltis-live-auth-install-again");
        await installAuthTables();

        const adaId = await insertUserByHand("ada@example.test");

        await harness.adminExecute(
            `insert into ${harness.qualifiedName("reset_tokens")} (id, user_id, email, token_hash, expires_at) `
            + "values (gen_random_uuid(), $1, 'ada@example.test', 'a hash', now() + interval '10 minutes')",
            [adaId]
        );

        const identitiesBefore = await tableIdentities();
        const report = await installAuthTables();

        expect(report.createdTables).toEqual([]);
        expect(report.existingTables).toEqual(AUTH_TABLE_NAMES.map(reportedName));
        expect(await tableIdentities()).toEqual(identitiesBefore);
        expect([await rowCountOf("users"), await rowCountOf("reset_tokens")]).toEqual([1, 1]);
    });

    liveTest("a second run puts back an index that was dropped, so a token's hash is unique again", async () =>
    {
        await bootWithoutTables("voltis-live-auth-install-index");
        await installAuthTables();
        await harness.adminExecuteRaw(`drop index ${harness.qualifiedName("reset_tokens_token_hash_idx")}`);

        expect(await indexesOf("reset_tokens")).not.toContain("reset_tokens_token_hash_idx");

        await installAuthTables();

        const adaId = await insertUserByHand("ada@example.test");
        const insertLink = async (): Promise<unknown> => await harness.adminExecute(
            `insert into ${harness.qualifiedName("reset_tokens")} (id, user_id, email, token_hash, expires_at) `
            + "values (gen_random_uuid(), $1, 'ada@example.test', 'the same hash', now() + interval '10 minutes')",
            [adaId]
        );

        expect(await indexesOf("reset_tokens")).toContain("reset_tokens_token_hash_idx");

        await insertLink();

        const duplicateRefusal = await FailureCapture.rejection(insertLink);

        expect(String(duplicateRefusal)).toContain("reset_tokens_token_hash_idx");
    });

    liveTest("with the users table and the reset links table there, it creates only the other two, which refer to the users table that was there", async () =>
    {
        await bootWithoutTables("voltis-live-auth-install-rest");
        await installAuthTables();
        await harness.adminExecuteRaw(
            `drop table ${harness.qualifiedName("magic_login_links")}; drop table ${harness.qualifiedName("email_verification_codes")};`
        );

        const usersTableIdentity = (await tableIdentities())[0];
        const report = await installAuthTables();

        expect(report.createdTables).toEqual([reportedName("magic_login_links"), reportedName("email_verification_codes")]);
        expect(report.existingTables).toEqual([reportedName("users"), reportedName("reset_tokens")]);
        expect((await tableIdentities())[0]).toBe(usersTableIdentity);
        expect(await foreignKeysOf("magic_login_links")).toEqual(["FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE"]);
        expect(await foreignKeysOf("email_verification_codes")).toEqual(["FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE"]);
    });
});

describe("auth:install-tables — what it refuses, creating none of the four", () =>
{
    LiveApp.installTeardown();

    liveTest.each(PLANTED_TABLES)("%s is refused with AuthTableMismatchError naming the table, and every table is left as it was", async (_label, planted) =>
    {
        await harness.adminExecuteRaw(planted.plantSql);

        const plantedColumns = await columnsOf(planted.tableName);

        await bootWithoutTables("voltis-live-auth-install-refused");

        const refusal = await FailureCapture.rejection(installAuthTables, AuthTableMismatchError);

        expect([refusal.tableKey, refusal.tableName, refusal.schemaName]).toEqual([planted.tableKey, planted.tableName, harness.schemaName]);
        expect(refusal.missingColumns).toEqual(planted.missingColumns);
        expect(refusal.message).toContain(planted.refusalPhrase);
        expect(refusal.message).toContain("Nothing was changed");
        expect(await harness.tablesInOwnSchema()).toEqual([planted.tableName]);
        expect(await columnsOf(planted.tableName)).toEqual(plantedColumns);
    });

    liveTest("a users table declared in a schema of its own is refused with AuthConfigInvalidError naming the schema, before any table is created", async () =>
    {
        await bootWithoutTables("voltis-live-auth-install-schema", {
            [USERS_TABLE_DECLARATION_PATH]: variantOverride("users-table-in-its-own-schema.ts"),
        });

        const refusal = await FailureCapture.rejection(installAuthTables, AuthConfigInvalidError);

        expect(refusal.configKeyPath).toBe("the users table");
        expect(refusal.message).toContain("it is declared in the schema 'accounts'");
        expect(refusal.message).toContain(`${INSTALL_COMMAND} --print`);
        // The statements name no schema, so without the refusal they
        // would create every table in the creation schema: the test file's own.
        expect(await harness.tablesInOwnSchema()).toEqual([]);
    });
});

describe("the inspectors that read whether the tables are installed", () =>
{
    LiveApp.installTeardown();

    liveTest("the session table's inspector reads a name that reaches nothing as absent", async () =>
    {
        const { application } = await bootWithoutTables("voltis-live-auth-inspect-session-absent");

        const inspection = await (await sessionTableInstallerOf(application)).inspect();

        expect([inspection.state, inspection.tableName, inspection.creationSchema]).toEqual(["absent", "sessions", harness.schemaName]);
    });

    liveTest("the session table's inspector reads the table session:install-table created as installed, in the test file's schema", async () =>
    {
        const { application } = await bootWithoutTables("voltis-live-auth-inspect-session-installed");
        const installer = await sessionTableInstallerOf(application);

        await installer.install();

        const inspection = await installer.inspect();

        expect(inspection.state).toBe("installed");
        expect(inspection.state === "installed" ? inspection.schemaName : null).toBe(harness.schemaName);
    });

    liveTest.each([
        ["a session table whose user_id is a uuid where session.userIdType names bigint", SessionSchemaSql.render("sessions", SessionUserIdType.Uuid), []],
        ["a session table lacking columns", `create table ${harness.qualifiedName("sessions")} (id text primary key)`, SessionSchemaSql.columnNames().filter((columnName) => columnName !== "id")],
    ] as const)("the session table's inspector reads %s as a table of another shape, naming any column it lacks", async (_label, plantSql, missingColumns) =>
    {
        await harness.adminExecuteRaw(plantSql);

        const { application } = await bootWithoutTables("voltis-live-auth-inspect-session-other");

        const inspection = await (await sessionTableInstallerOf(application)).inspect();

        expect(inspection.state).toBe("mismatched");
        expect(inspection.state === "mismatched" ? inspection.missingColumns : null).toEqual(missingColumns);
    });

    liveTest("with none of the tables there, the installation status names the session table, the users table and each table of links and codes as missing", async () =>
    {
        await bootWithoutTables("voltis-live-auth-inspect-status-absent");

        expect(await Auth.installationStatus()).toEqual({
            installed: false,
            missing: [
                { gap: AuthInstallationGap.SessionsTable, summary: "The session table 'sessions' does not exist.", command: "bun voltis session:install-table" },
                { gap: AuthInstallationGap.UsersTable, summary: "The users table 'users' does not exist.", command: INSTALL_COMMAND },
                {
                    gap: AuthInstallationGap.TokenTables,
                    summary: "The table 'reset_tokens' does not exist. The table 'magic_login_links' does not exist. " +
                        "The table 'email_verification_codes' does not exist.",
                    command: INSTALL_COMMAND,
                },
            ],
        });
    });

    liveTest.each(USERS_TABLE_FORMS)("for %s, once both install commands have run and the app's own columns are added, the installation status reads every table as installed", async (_label, form) =>
    {
        const { application } = await bootWithoutTables("voltis-live-auth-inspect-status-installed", form.overrides);

        await (await sessionTableInstallerOf(application)).install();
        await installAuthTables();
        await AuthLiveApp.addAppOwnUsersColumns(harness);

        expect(await Auth.installationStatus()).toEqual({ installed: true });
    });

    liveTest.each([
        [
            "a users table whose key is a uuid where the declaration gives a bigint",
            "users",
            `create table ${harness.qualifiedName("users")} (id uuid primary key, email text not null, password_hash text, ` +
                "email_verified_at timestamptz(3), sessions_invalidated_stamp text not null default gen_random_uuid()::text, " +
                "created_at timestamptz(3) not null default now(), updated_at timestamptz(3) not null default now(), " +
                "deleted_at timestamptz(3), first_name text not null, last_name text)",
            { gap: AuthInstallationGap.UsersTable, summary: "The name 'users' reaches something that is not the users table the command creates. The command says what is wrong with it.", command: INSTALL_COMMAND },
        ],
        [
            "a reset links table whose user_id is a uuid where the users table's key is a bigint",
            "reset_tokens",
            `create table ${harness.qualifiedName("reset_tokens")} (id uuid primary key, user_id uuid not null, ${LINK_COLUMNS_SQL})`,
            { gap: AuthInstallationGap.TokenTables, summary: "The name 'reset_tokens' reaches something that is not the table the command creates. The command says what is wrong with it.", command: INSTALL_COMMAND },
        ],
    ] as const)("with %s, the installation status names that table, and only it, as not the one the command creates", async (_label, tableName, plantSql, expectedGap) =>
    {
        const { application } = await bootWithoutTables("voltis-live-auth-inspect-status-other");

        await (await sessionTableInstallerOf(application)).install();
        await installAuthTables();
        await AuthLiveApp.addAppOwnUsersColumns(harness);
        await harness.adminExecuteRaw(`drop table ${harness.qualifiedName(tableName)} cascade; ${plantSql};`);

        expect(await Auth.installationStatus()).toEqual({ installed: false, missing: [expectedGap] });
    });
});

describe("auth:install-tables run as a process, as an operator runs it", () =>
{
    // Registered first, so a command still running from a composed root
    // is killed before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    liveTest("--print shows the SQL with the citext extension first, every table referring to the users table with a foreign key that deletes with it, and the stamp filled by the database, and creates nothing", async () =>
    {
        const app = await AuthLiveApp.compose(harness, { applicationName: "voltis-live-auth-install-print", mailer: null });

        const printed = await SubprocessApp.runToExit(app.composedRoot, {
            arguments: ["auth:install-tables", "--print"],
            exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
        });

        printed.expectExitCode(0);
        expect(printed.standardOutput.split("\n")[0]).toBe("create extension if not exists citext with schema public;");

        for (const tableName of AUTH_TABLE_NAMES)
        {
            expect(printed.standardOutput).toContain(`create table if not exists "${tableName}" (`);
        }

        expect(printed.standardOutput.split("references \"users\" (\"id\") on delete cascade")).toHaveLength(4);
        expect(printed.standardOutput).toContain("\"sessions_invalidated_stamp\" text not null default gen_random_uuid()::text");
        expect(printed.standardOutput).not.toContain("sessions_invalidated_count");
        expect(await harness.tablesInOwnSchema()).toEqual([]);
    }, ONE_COMMAND_CASE_TIMEOUT_MS);

    liveTest("over a schema with none of its tables, it creates the four, names each with its schema, and ends by naming the app's own columns the users table lacks", async () =>
    {
        const app = await AuthLiveApp.compose(harness, { applicationName: "voltis-live-auth-install-process", mailer: null });

        const installed = await SubprocessApp.runToExit(app.composedRoot, {
            arguments: ["auth:install-tables"],
            exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
        });

        installed.expectExitCode(0);
        expect(installed.standardOutput).toContain(`Created: ${AUTH_TABLE_NAMES.map(reportedName).join(", ")}.`);
        expect(installed.standardOutput).not.toContain("Already installed:");
        expect(installed.standardOutput).toContain("which 'voltis_live_auth_tables_install.users' does not have yet: first_name, last_name.");
        expect(installed.standardOutput).toContain("ALTER TABLE voltis_live_auth_tables_install.users ADD COLUMN first_name <its type>;");
        expect(await harness.tablesInOwnSchema()).toEqual([...AUTH_TABLE_NAMES].sort());
    }, ONE_COMMAND_CASE_TIMEOUT_MS);

    liveTest("run again, it says each table is already installed and creates nothing", async () =>
    {
        const { composedRoot } = await bootWithoutTables("voltis-live-auth-install-process-again");

        await installAuthTables();

        const identitiesBefore = await tableIdentities();
        const installedAgain = await SubprocessApp.runToExit(composedRoot, {
            arguments: ["auth:install-tables"],
            exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
        });

        installedAgain.expectExitCode(0);
        expect(installedAgain.standardOutput).toContain(`Already installed: ${AUTH_TABLE_NAMES.map(reportedName).join(", ")}.`);
        expect(installedAgain.standardOutput).not.toContain("Created:");
        expect(await tableIdentities()).toEqual(identitiesBefore);
    }, ONE_COMMAND_CASE_TIMEOUT_MS);

    liveTest("once the app's own columns are added to the users table, it names none", async () =>
    {
        const { composedRoot } = await bootWithoutTables("voltis-live-auth-install-process-columns");

        await installAuthTables();
        await AuthLiveApp.addAppOwnUsersColumns(harness);

        const installedAgain = await SubprocessApp.runToExit(composedRoot, {
            arguments: ["auth:install-tables"],
            exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
        });

        installedAgain.expectExitCode(0);
        expect(installedAgain.standardOutput).toContain("Already installed:");
        expect(installedAgain.standardOutput).not.toContain("does not have yet");
        expect(installedAgain.standardOutput).not.toContain("ALTER TABLE");
    }, ONE_COMMAND_CASE_TIMEOUT_MS);

    liveTest("over a reset links table of another shape, it fails with exit code 1, naming the error and the setting that renames the table, and creates none of the four", async () =>
    {
        const app = await AuthLiveApp.compose(harness, { applicationName: "voltis-live-auth-install-process-refused", mailer: null });

        await harness.adminExecuteRaw(`create table ${harness.qualifiedName("reset_tokens")} (id text primary key)`);

        const refused = await SubprocessApp.runToExit(app.composedRoot, {
            arguments: ["auth:install-tables"],
            exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
        });

        refused.expectExitCode(1);
        expect(refused.terminalText).toContain("AuthTableMismatchError");
        expect(refused.terminalText).toContain("auth.passwords.table");
        expect(refused.terminalText).toContain("Nothing was changed");
        expect(await harness.tablesInOwnSchema()).toEqual(["reset_tokens"]);
        expect(await columnsOf("reset_tokens")).toEqual(["id text not null"]);
    }, ONE_COMMAND_CASE_TIMEOUT_MS);

    liveTest("session:install-table, run as a process once auth's tables are there, creates the session table beside them", async () =>
    {
        const { composedRoot } = await bootWithoutTables("voltis-live-auth-install-process-sessions");

        await installAuthTables();

        const sessionInstall = await SubprocessApp.runToExit(composedRoot, {
            arguments: ["session:install-table"],
            exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
        });

        sessionInstall.expectExitCode(0);
        expect(await harness.tablesInOwnSchema()).toEqual([...AUTH_TABLE_NAMES, "sessions"].sort());
    }, ONE_COMMAND_CASE_TIMEOUT_MS);
});
