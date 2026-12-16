import { describe, expect, test } from "bun:test";

import { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { AuthSchemaSql } from "#voltis/modules/Auth/Install/AuthSchemaSql";
import { userColumns } from "#voltis/modules/Auth/Schema/Helpers/userColumns";
import type { AuthTableNames } from "#voltis/modules/Auth/Types/AuthTableNames";
import { citext } from "#voltis/modules/Database/Schema/Helpers/citext";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The SQL `auth:install-tables` runs and `--print` shows: the users table
 * written from the app's own declaration, and the three tables of links
 * and codes, whose `user_id` follows the kind of the users table's key.
 * The SQL is the defence here: every statement must be idempotent, every
 * identifier quoted, and a name with a double quote in it escaped, since
 * the users table's name and column names come from the app's code. Each
 * form of the table is pinned as the text Postgres is sent.
 */

const TABLE_NAMES: AuthTableNames = {
    resetTokens: "reset_tokens",
    magicLinks: "magic_login_links",
    verificationCodes: "email_verification_codes",
};

const CITEXT_EXTENSION = "create extension if not exists citext with schema public;";

function definitionOf(usersTable: { readonly $definition: unknown }): TableDefinition
{
    return usersTable.$definition as TableDefinition;
}

/** The users table's statement for `usersTable`, alone. */
function usersStatementOf(usersTable: { readonly $definition: unknown }): string
{
    return AuthSchemaSql.renderTables(definitionOf(usersTable), TABLE_NAMES, ["users"]).replace(`${CITEXT_EXTENSION}\n\n`, "");
}

/** The statements of one table of links or codes, for `usersTable`. */
function linkOrCodeStatementsOf(usersTable: { readonly $definition: unknown }, tableKey: "resetTokens" | "magicLinks" | "verificationCodes"): string
{
    return AuthSchemaSql.renderTables(definitionOf(usersTable), TABLE_NAMES, [tableKey]).replace(`${CITEXT_EXTENSION}\n\n`, "");
}

const BIGINT_USERS_STATEMENT = [
    'create table if not exists "users" (',
    '    "id" bigint generated always as identity primary key,',
    '    "email" citext not null,',
    '    "password_hash" text,',
    '    "email_verified_at" timestamptz(3),',
    '    "sessions_invalidated_stamp" text not null default gen_random_uuid()::text,',
    '    "created_at" timestamptz(3) not null default now(),',
    '    "updated_at" timestamptz(3) not null default now(),',
    '    constraint "users_email_key" unique ("email")',
    ");",
].join("\n");

describe("AuthSchemaSql — the users table", () =>
{
    test("a bigint key with timestamps: the five framework columns and the two timestamps, with the address unique", () =>
    {
        expect(usersStatementOf(TestUsersTable.bigint)).toBe(BIGINT_USERS_STATEMENT);
    });

    test("a uuid key is filled by the database, so createUser() never sends one", () =>
    {
        expect(usersStatementOf(TestUsersTable.uuid)).toBe(BIGINT_USERS_STATEMENT.replace(
            '"id" bigint generated always as identity primary key',
            '"id" uuid primary key default uuidv7()'
        ));
    });

    test("soft deletes add the column a retired user's time is kept in", () =>
    {
        expect(usersStatementOf(TestUsersTable.withSoftDeletes)).toBe(BIGINT_USERS_STATEMENT.replace(
            '    "updated_at" timestamptz(3) not null default now(),\n',
            '    "updated_at" timestamptz(3) not null default now(),\n    "deleted_at" timestamptz(3),\n'
        ));
    });

    test("with no timestamps declared, only the framework's five columns are created, and no column of the app's own", () =>
    {
        const bare = table("members", { ...userColumns(), nickname: citext() });

        expect(usersStatementOf(bare)).toBe([
            'create table if not exists "members" (',
            '    "id" bigint generated always as identity primary key,',
            '    "email" citext not null,',
            '    "password_hash" text,',
            '    "email_verified_at" timestamptz(3),',
            '    "sessions_invalidated_stamp" text not null default gen_random_uuid()::text,',
            '    constraint "members_email_key" unique ("email")',
            ");",
        ].join("\n"));
        expect(AuthSchemaSql.declaredColumnNames(definitionOf(bare))).toContain("nickname");
        expect(AuthSchemaSql.installedColumnNames("users", definitionOf(bare))).not.toContain("nickname");
    });

    test("the declaration's own column names are used, for the key and the address alike", () =>
    {
        const renamed = table("users", { ...userColumns(), id: idPrimaryKey("user_key"), email: citext("login_email").unique() });
        const statement = usersStatementOf(renamed);

        expect(statement).toContain('    "user_key" bigint generated always as identity primary key,');
        expect(statement).toContain('constraint "users_login_email_key" unique ("login_email")');
        expect(AuthSchemaSql.keyColumnName(definitionOf(renamed))).toBe("user_key");
    });

    test("a name holding a double quote is escaped by doubling it, so it can never close the identifier and add SQL", () =>
    {
        const hostile = table('users"; drop table accounts; --', { ...userColumns() });
        const statement = usersStatementOf(hostile);

        expect(statement).toStartWith('create table if not exists "users""; drop table accounts; --" (');
        expect(statement).toContain('constraint "users""; drop table accounts; --_email_key" unique ("email")');
        expect(AuthSchemaSql.quoteIdentifier('a"b"c')).toBe('"a""b""c"');
    });
});

describe("AuthSchemaSql — the tables of links and codes", () =>
{
    test("a table of links refers to the users table's key, and its rows go with their user's row", () =>
    {
        expect(linkOrCodeStatementsOf(TestUsersTable.bigint, "resetTokens")).toBe([
            'create table if not exists "reset_tokens" (',
            '    "id" uuid primary key,',
            '    "user_id" bigint not null references "users" ("id") on delete cascade,',
            '    "email" citext not null,',
            '    "token_hash" text not null,',
            '    "expires_at" timestamptz(3) not null,',
            '    "created_at" timestamptz(3) not null default now()',
            ");",
            'create unique index if not exists "reset_tokens_token_hash_idx" on "reset_tokens" ("token_hash");',
            'create index if not exists "reset_tokens_user_id_idx" on "reset_tokens" ("user_id");',
            'create index if not exists "reset_tokens_expires_at_idx" on "reset_tokens" ("expires_at");',
        ].join("\n"));
    });

    test("a magic link's table is the same shape under its own name, its token unique so no two links share one", () =>
    {
        expect(linkOrCodeStatementsOf(TestUsersTable.bigint, "magicLinks"))
            .toBe(linkOrCodeStatementsOf(TestUsersTable.bigint, "resetTokens").replaceAll("reset_tokens", "magic_login_links"));
    });

    test("the codes table holds a hash and never a code, with a count of wrong tries starting at none", () =>
    {
        expect(linkOrCodeStatementsOf(TestUsersTable.bigint, "verificationCodes")).toBe([
            'create table if not exists "email_verification_codes" (',
            '    "id" uuid primary key,',
            '    "user_id" bigint not null references "users" ("id") on delete cascade,',
            '    "purpose" text not null,',
            '    "email" citext,',
            '    "code_hash" text,',
            '    "failed_attempts" integer not null default 0,',
            '    "expires_at" timestamptz(3),',
            '    "send_failed_at" timestamptz(3),',
            '    "created_at" timestamptz(3) not null default now()',
            ");",
            'create index if not exists "email_verification_codes_user_id_idx" on "email_verification_codes" ("user_id");',
            'create index if not exists "email_verification_codes_expires_at_idx" on "email_verification_codes" ("expires_at");',
        ].join("\n"));
    });

    test.each(["resetTokens", "magicLinks", "verificationCodes"] as const)("the %s table's user_id is a uuid when the users table's key is", (tableKey) =>
    {
        const statements = linkOrCodeStatementsOf(TestUsersTable.uuid, tableKey);

        expect(statements).toContain('    "user_id" uuid not null references "users" ("id") on delete cascade,');
        expect(statements).not.toContain("bigint");
    });

    test("user_id refers to the key by the column name the declaration gives it", () =>
    {
        const renamedKey = table("accounts", { ...userColumns({ id: UserIdType.Uuid }), id: userColumns({ id: UserIdType.Uuid }).id });
        const withNamedKey = table("accounts", { ...userColumns(), id: idPrimaryKey("account_id") });

        expect(linkOrCodeStatementsOf(renamedKey, "resetTokens")).toContain('references "accounts" ("id")');
        expect(linkOrCodeStatementsOf(withNamedKey, "resetTokens")).toContain('references "accounts" ("account_id")');
    });

    test("each table takes the name its setting gives it, and its indexes are named after it", () =>
    {
        const renamedTables: AuthTableNames = { resetTokens: "app_resets", magicLinks: "app_magic", verificationCodes: "app_codes" };
        const sql = AuthSchemaSql.render(definitionOf(TestUsersTable.bigint), renamedTables);

        expect(sql).toContain('create table if not exists "app_resets" (');
        expect(sql).toContain('create unique index if not exists "app_magic_token_hash_idx" on "app_magic" ("token_hash");');
        expect(sql).toContain('create index if not exists "app_codes_expires_at_idx" on "app_codes" ("expires_at");');
        expect(sql).not.toContain("reset_tokens");
    });
});

describe("AuthSchemaSql — the whole install", () =>
{
    const fullSql = AuthSchemaSql.render(definitionOf(TestUsersTable.bigint), TABLE_NAMES);

    test("begins with the citext extension, in the public schema, which every email column's type needs", () =>
    {
        expect(fullSql).toStartWith(`${CITEXT_EXTENSION}\n\n`);
    });

    test("creates the users table first, since the other three refer to it, then the links and the codes", () =>
    {
        const order = ['"users" (', '"reset_tokens" (', '"magic_login_links" (', '"email_verification_codes" ('].map((name) => fullSql.indexOf(`create table if not exists ${name}`));

        expect(order.every((position) => position > 0)).toBe(true);
        expect([...order].sort((first, second) => first - second)).toEqual(order);
        expect(AuthSchemaSql.TABLE_KEYS).toEqual(["users", "resetTokens", "magicLinks", "verificationCodes"]);
    });

    test("every statement can run again safely: each create says if not exists", () =>
    {
        const statements = fullSql.split(/;\n*/u).map((statement) => statement.trim()).filter((statement) => statement !== "");

        expect(statements.length).toBe(13);
        expect(statements.filter((statement) => statement.includes("if not exists") === false)).toEqual([]);
    });

    test("a subset is written in the install's order, whatever order it is asked for in", () =>
    {
        const subset = AuthSchemaSql.renderTables(definitionOf(TestUsersTable.bigint), TABLE_NAMES, ["verificationCodes", "resetTokens"]);

        expect(subset.indexOf('"reset_tokens" (')).toBeLessThan(subset.indexOf('"email_verification_codes" ('));
        expect(subset).not.toContain('create table if not exists "users"');
        expect(subset).not.toContain('"magic_login_links" (');
    });

    test("the names, columns and key type each table is inspected by come from the same declaration the SQL does", () =>
    {
        const users = definitionOf(TestUsersTable.uuid);

        expect(AuthSchemaSql.tableNameOf("users", users, TABLE_NAMES)).toBe("users");
        expect(AuthSchemaSql.tableNameOf("magicLinks", users, TABLE_NAMES)).toBe("magic_login_links");
        expect(AuthSchemaSql.reportedKeyTypeOf(users)).toBe("uuid");
        expect(AuthSchemaSql.reportedKeyTypeOf(definitionOf(TestUsersTable.bigint))).toBe("bigint");
        expect(AuthSchemaSql.installedColumnNames("users", users)).toEqual([
            "id", "email", "password_hash", "email_verified_at", "sessions_invalidated_stamp", "created_at", "updated_at",
        ]);
    });
});
