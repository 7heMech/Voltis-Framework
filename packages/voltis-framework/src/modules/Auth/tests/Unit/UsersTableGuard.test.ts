import { describe, expect, test } from "bun:test";

import { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { AuthUsersTableError } from "#voltis/modules/Auth/Errors/AuthUsersTableError";
import { UsersTableGuard } from "#voltis/modules/Auth/Internal/UsersTableGuard";
import { userColumns } from "#voltis/modules/Auth/Schema/Helpers/userColumns";
import { genRandomUuid } from "#voltis/modules/Database/Query/Helpers/genRandomUuid";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { citext } from "#voltis/modules/Database/Schema/Helpers/citext";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamp } from "#voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { unique } from "#voltis/modules/Database/Schema/Helpers/unique";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { varchar } from "#voltis/modules/Database/Schema/Helpers/varchar";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The runtime check `Auth.configure()` makes of the table it is given.
 * The types refuse a table that lacks an auth column for a typed app;
 * this refuses it for a JavaScript caller and a table passed through a
 * cast, and adds what no type sees: a unique address, a stamp that fills
 * itself, and a key of the kind the session keeps. Each of the five
 * framework columns is tried missing, of another SQL type and of another
 * nullability, and each refusal is pinned by the column it names.
 */

/** The framework's five columns, as `userColumns()` declares them, beside a column of the app's own. */
function frameworkColumnsWith(replacements: Readonly<Record<string, unknown>>, removed: readonly string[] = []): Record<string, unknown>
{
    const columns: Record<string, unknown> = { ...userColumns(), firstName: text(), ...replacements };

    for (const columnName of removed)
    {
        delete columns[columnName];
    }

    return columns;
}

/** A users table declared from `columns`, built through `table()` as an app's would be. */
function usersTableOf(columns: Record<string, unknown>, options: Record<string, unknown> = {}): unknown
{
    return (table as unknown as (name: string, columns: Record<string, unknown>, options: Record<string, unknown>) => unknown)("users", columns, options);
}

function refusalOf(usersTable: unknown, sessionUserIdType: UserIdType = UserIdType.Bigint): AuthUsersTableError
{
    return FailureCapture.thrown(() => UsersTableGuard.requireUsableTable(usersTable, sessionUserIdType), AuthUsersTableError);
}

describe("UsersTableGuard — tables it accepts", () =>
{
    test.each([
        ["the bigint table, with a bigint session", TestUsersTable.bigint, UserIdType.Bigint],
        ["the uuid table, with a uuid session", TestUsersTable.uuid, UserIdType.Uuid],
        ["the table with soft deletes", TestUsersTable.withSoftDeletes, UserIdType.Bigint],
    ])("%s is accepted", (_label, usersTable, sessionUserIdType) =>
    {
        expect(() => UsersTableGuard.requireUsableTable(usersTable, sessionUserIdType)).not.toThrow();
    });

    test("a table is read by its shape, so one built by another copy of the Database module is accepted", () =>
    {
        const fromAnotherCopy = { $definition: TestUsersTable.bigint.$definition };

        expect(() => UsersTableGuard.requireUsableTable(fromAnotherCopy, UserIdType.Bigint)).not.toThrow();
    });

    test("a column of the app's own beside the framework's is left alone, as is a column name of its own for a framework column", () =>
    {
        const renamedColumns = frameworkColumnsWith({ email: citext("login_email").unique() });

        expect(() => UsersTableGuard.requireUsableTable(usersTableOf(renamedColumns), UserIdType.Bigint)).not.toThrow();
    });
});

describe("UsersTableGuard — a value that is no table", () =>
{
    test.each([
        ["null", null],
        ["undefined", undefined],
        ["the table's name as text", "users"],
        ["an empty object", {}],
        ["an object whose definition has no name", { $definition: { columns: [], hasColumn: (): boolean => true } }],
        ["an object whose definition's columns are not a list", { $definition: { name: "users", columns: {}, hasColumn: (): boolean => true } }],
        ["an object whose definition cannot be asked for a column", { $definition: { name: "users", columns: [] } }],
        ["an object whose definition can say it has a column but cannot hand one back", {
            $definition: { name: "users", columns: [], primaryKey: ["id"], uniqueConstraints: [], hasColumn: (): boolean => true },
        }],
        ["an object whose definition has no primary key", {
            $definition: { name: "users", columns: [], uniqueConstraints: [], hasColumn: (): boolean => true, column: (): unknown => ({}) },
        }],
        ["an object whose definition has no unique constraints", {
            $definition: { name: "users", columns: [], primaryKey: ["id"], hasColumn: (): boolean => true, column: (): unknown => ({}) },
        }],
    ])("%s is refused as not a table, with no column named", (_label, candidate) =>
    {
        const refusal = refusalOf(candidate);

        expect(refusal.columnName).toBeNull();
        expect(refusal.message).toContain("`users` is not a table declared with table() from 'voltis/database'.");
    });
});

describe("UsersTableGuard — each framework column missing", () =>
{
    test.each(["email", "passwordHash", "emailVerifiedAt", "sessionsInvalidatedStamp"])("a table with no %s is refused, naming it", (columnName) =>
    {
        const refusal = refusalOf(usersTableOf(frameworkColumnsWith({}, [columnName])));

        expect(refusal.columnName).toBe(columnName);
        expect(refusal.message).toContain(`the table 'users' has no '${columnName}' column.`);
    });

    test("a table with no id column is refused, naming it", () =>
    {
        const refusal = refusalOf(usersTableOf(frameworkColumnsWith({ handle: text().primaryKey() }, ["id"])));

        expect(refusal.columnName).toBe("id");
        expect(refusal.message).toContain("has no 'id' column.");
    });
});

describe("UsersTableGuard — each framework column of another SQL type", () =>
{
    test.each([
        ["id", "an integer, not a bigint", { id: integer().primaryKey() }, "int4"],
        ["email", "text, which compares with regard to case", { email: text().unique() }, "text"],
        ["email", "a varchar", { email: varchar(254).unique() }, "varchar"],
        ["passwordHash", "citext", { passwordHash: citext().nullable() }, "citext"],
        ["emailVerifiedAt", "a timestamp without a time zone", { emailVerifiedAt: timestamp(3).nullable() }, "timestamp"],
        ["sessionsInvalidatedStamp", "a uuid", { sessionsInvalidatedStamp: uuid().default(genRandomUuid()) }, "uuid"],
    ] as const)("%s as %s is refused, naming the column and the type it has", (columnName, _label, replacement, foundType) =>
    {
        const refusal = refusalOf(usersTableOf(frameworkColumnsWith(replacement)));

        expect(refusal.columnName).toBe(columnName);
        expect(refusal.message).toContain(`its '${columnName}' column has the SQL type '${foundType}', and must have`);
    });
});

describe("UsersTableGuard — each framework column of another nullability", () =>
{
    test.each([
        ["email", "nullable", { email: citext().nullable().unique() }, "must not be nullable"],
        ["passwordHash", "not nullable, so an account could not be made with no password", { passwordHash: text() }, "must be nullable"],
        ["emailVerifiedAt", "not nullable, so no address could be unverified", { emailVerifiedAt: timestamptz(3) }, "must be nullable"],
        ["sessionsInvalidatedStamp", "nullable", { sessionsInvalidatedStamp: text().nullable().default(genRandomUuid()) }, "must not be nullable"],
    ] as const)("%s %s is refused", (columnName, _label, replacement, requirement) =>
    {
        const refusal = refusalOf(usersTableOf(frameworkColumnsWith(replacement)));

        expect(refusal.columnName).toBe(columnName);
        expect(refusal.message).toContain(`its '${columnName}' column ${requirement}.`);
    });
});

describe("UsersTableGuard — what no type can see", () =>
{
    test("an email column that is not unique is refused, since an address must name one user and createUser() relies on the constraint", () =>
    {
        const refusal = refusalOf(usersTableOf(frameworkColumnsWith({ email: citext() })));

        expect(refusal.columnName).toBe("email");
        expect(refusal.message).toContain("its 'email' column must be unique by itself.");
    });

    test("an email column unique only together with another column is refused: two rows could hold one address", () =>
    {
        const columns = frameworkColumnsWith({ email: citext() });
        const usersTable = usersTableOf(columns, {
            uniques: (users: Record<string, unknown>) => [unique(users["email"] as never, users["firstName"] as never)],
        });

        expect(refusalOf(usersTable).columnName).toBe("email");
    });

    test("a stamp column with no default is refused, since createUser() leaves it out of its insert", () =>
    {
        const refusal = refusalOf(usersTableOf(frameworkColumnsWith({ sessionsInvalidatedStamp: text() })));

        expect(refusal.columnName).toBe("sessionsInvalidatedStamp");
        expect(refusal.message).toContain("must have a default that gives each row a random value");
    });

    test("a key made of the id and another column is refused, since a session keeps its user's id alone", () =>
    {
        const compositeKey = usersTableOf(frameworkColumnsWith({ id: bigint().asNumber().identity() }), { primaryKey: ["id", "firstName"] });
        const refusal = refusalOf(compositeKey);

        expect(refusal.columnName).toBe("id");
        expect(refusal.message).toContain("its primary key must be the 'id' column alone.");
    });

    test.each([
        ["a bigint key while sessions keep uuid ids", TestUsersTable.bigint, UserIdType.Uuid, "int8", "uuid"],
        ["a uuid key while sessions keep bigint ids", TestUsersTable.uuid, UserIdType.Bigint, "uuid", "bigint"],
    ] as const)("%s is refused, naming session.userIdType and the userColumns() call that matches it", (_label, usersTable, sessionUserIdType, keyType, sessionType) =>
    {
        const refusal = refusalOf(usersTable, sessionUserIdType);

        expect(refusal.columnName).toBe("id");
        expect(refusal.message).toContain(`its 'id' column has the SQL type '${keyType}', while session.userIdType in config/session.ts is '${sessionType}'.`);
        expect(refusal.message).toContain(`userColumns({ id: '${sessionType}' })`);
    });
});
