import { describe, expect, test } from "bun:test";

import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { userColumns } from "@voltis/modules/Auth/Schema/Helpers/userColumns";
import type { UserIdType as UserIdTypeValue } from "@voltis/modules/Auth/Enums/UserIdType";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * `userColumns()`, the framework's part of an app's users table, spread
 * into the app's own column map. Each of the five columns is pinned as
 * the Auth module's statements and the users table guard read it: the
 * key, an address that is unique and compares without regard to case, a
 * hash that may be absent, a verified time that may be absent, and a
 * stamp the database fills with a random value. A column declared any
 * other way here would be refused by the guard at `Auth.configure()`, or
 * would let two rows hold one address.
 */

describe("userColumns() — the five framework columns", () =>
{
    const columns = userColumns();

    test("it declares the five columns the framework reads and writes, and no column of the app's own", () =>
    {
        expect(Object.keys(columns)).toEqual(["id", "email", "passwordHash", "emailVerifiedAt", "sessionsInvalidatedStamp"]);
    });

    test("the key is a bigint identity read as a number, the primary key, filled by the database", () =>
    {
        expect([columns.id.sqlType, columns.id.isPrimary, columns.id.isNullable, columns.id.identityGeneration]).toEqual(["int8", true, false, "always"]);
    });

    test("the address is citext, so it compares without regard to case, unique by itself, and never null", () =>
    {
        expect([columns.email.sqlType, columns.email.isUnique, columns.email.isNullable, columns.email.defaultValue]).toEqual(["citext", true, false, null]);
    });

    test("the password hash is text and may be null, for an account made with no password", () =>
    {
        expect([columns.passwordHash.sqlType, columns.passwordHash.isNullable, columns.passwordHash.defaultValue]).toEqual(["text", true, null]);
    });

    test("the verified time is a timestamptz kept to the millisecond, and is null while the address is unproven", () =>
    {
        expect([columns.emailVerifiedAt.sqlType, columns.emailVerifiedAt.isNullable]).toEqual(["timestamptz", true]);
        expect((columns.emailVerifiedAt as unknown as TemporalColumnDefinition<never, "timestamptz">).precision).toBe(3);
    });

    test("the stamp is text, never null, with a default the database fills, so createUser() can leave it out of its insert", () =>
    {
        expect([columns.sessionsInvalidatedStamp.sqlType, columns.sessionsInvalidatedStamp.isNullable]).toEqual(["text", false]);
        expect(columns.sessionsInvalidatedStamp.defaultValue).not.toBeNull();
    });

    test("no column but the key is the primary key, and only the address is unique", () =>
    {
        expect(Object.values(columns).filter((column) => column.isPrimary).length).toBe(1);
        expect(Object.entries(columns).filter(([, column]) => column.isUnique).map(([columnName]) => columnName)).toEqual(["email"]);
    });
});

describe("userColumns() — its option", () =>
{
    test("{ id: 'uuid' } gives the table a uuid key with a default the database fills, the other four columns unchanged", () =>
    {
        const uuidColumns = userColumns({ id: UserIdType.Uuid });

        expect([uuidColumns.id.sqlType, uuidColumns.id.isPrimary, uuidColumns.id.isNullable]).toEqual(["uuid", true, false]);
        expect(uuidColumns.id.defaultValue).not.toBeNull();
        expect([uuidColumns.email.sqlType, uuidColumns.sessionsInvalidatedStamp.sqlType]).toEqual(["citext", "text"]);
    });

    test("{ id: 'bigint' } is the default written out", () =>
    {
        expect(userColumns({ id: UserIdType.Bigint }).id.sqlType).toBe(userColumns().id.sqlType);
    });

    test("an id kind the types do not allow, from a JavaScript caller, gives the bigint key, which the guard holds to session.userIdType", () =>
    {
        expect(userColumns({ id: "int" as unknown as UserIdTypeValue }).id.sqlType).toBe("int8");
    });
});

describe("userColumns() — fresh declarations, and no config", () =>
{
    test("each call gives column objects of its own, so two tables never share one", () =>
    {
        const first = userColumns();
        const second = userColumns();

        for (const columnName of Object.keys(first) as (keyof typeof first)[])
        {
            expect([columnName, first[columnName] === second[columnName]]).toEqual([columnName, false]);
        }
    });

    test("it reads no config, so a schema file is loaded with no application booted", () =>
    {
        resetFrameworkGlobals();

        expect(() => userColumns({ id: UserIdType.Uuid })).not.toThrow();
    });

    test("spread into a table, the framework's columns take the snake_case names the install and the statements use", () =>
    {
        const users = table("users", { ...userColumns(), firstName: text() });

        expect(users.$definition.columns.map((column) => column.columnName)).toEqual([
            "id", "email", "password_hash", "email_verified_at", "sessions_invalidated_stamp", "first_name",
        ]);
    });
});
