import { describe, expect, test } from "bun:test";

import { Auth } from "@voltis/modules/Auth/Auth";
import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { userColumns } from "@voltis/modules/Auth/Schema/Helpers/userColumns";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { ConfigurableUsersTable } from "@voltis/modules/Auth/Types/ConfigurableUsersTable";
import type { NewUser } from "@voltis/modules/Auth/Types/NewUser";
import type { UsersTableNotDeclared } from "@voltis/modules/Auth/Types/UsersTableNotDeclared";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import { GeneratedStubTypeChecker } from "@voltis/modules/Testing/Internal/TypeScript/GeneratedStubTypeChecker";
import type { Equal, Expect } from "@voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * The types `userColumns()` gives a users table, and the compile errors
 * an app meets when its table cannot be the users table. Most of this
 * file is checked by `bun run typecheck`: each `Expect<Equal<…>>` must
 * compile and each `@ts-expect-error` fails the check if the line it
 * marks starts to compile. The framework is type-checked with no users
 * table declared, so here `AuthUser` reads as the type that says what to
 * add. The types an app sees once it has declared its table are checked
 * as an app's code, through the real compiler, in the slow-gated cases.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

type BigintRow = InferRow<typeof TestUsersTable.bigint>;

type UuidRow = InferRow<typeof TestUsersTable.uuid>;

// The framework's columns, as a row reads them, for each kind of key.
export type BigintKeyIsANumber = Expect<Equal<BigintRow["id"], number>>;
export type UuidKeyIsText = Expect<Equal<UuidRow["id"], string>>;
export type EmailIsText = Expect<Equal<BigintRow["email"], string>>;
export type HashMayBeNull = Expect<Equal<BigintRow["passwordHash"], string | null>>;
export type VerifiedTimeMayBeNull = Expect<Equal<BigintRow["emailVerifiedAt"], Instant | null>>;
export type StampIsText = Expect<Equal<BigintRow["sessionsInvalidatedStamp"], string>>;

// With no users table declared to AuthTypes, a user is the type whose one property says what to add.
export type UserBeforeDeclaring = Expect<Equal<AuthUser, UsersTableNotDeclared>>;
export type NewUserBeforeDeclaring = Expect<Equal<NewUser, UsersTableNotDeclared>>;
export type TableBeforeDeclaring = Expect<Equal<ConfigurableUsersTable, UsersTableNotDeclared>>;

/** Never called: it exists for the type checker to read. */
function typedUses(user: AuthUser): void
{
    // @ts-expect-error -- with no users table declared, a column cannot be read off a user.
    const email: string = user.email;

    // @ts-expect-error -- nor can a table be handed to Auth.configure() untyped.
    Auth.configure({ users: TestUsersTable.bigint });

    // @ts-expect-error -- the key is a bigint or a uuid, nothing else.
    userColumns({ id: "int" });

    void email;
}

/** An app's users table, as the template declares it, with the columns a case chooses in place of `userColumns()`'s spread. */
function usersTableStub(columnsLine: string): string
{
    return `import { userColumns } from 'voltis/auth';
import { citext, table, text, timestamps, timestamptz } from 'voltis/database';

export const users = table('users', {
    ${columnsLine}
    firstName: text(),
    ...timestamps(),
}, { timestamps: true });

declare module 'voltis/auth'
{
    interface AuthTypes
    {
        users: typeof users;
    }
}
`;
}

/** The module that names the table, and reads a user and makes one, as an app's code does. */
const USERS_MODULE_STUB = `import { Auth } from 'voltis/auth';
import type { AuthUser } from 'voltis/auth';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';

export function configureAuth(): void
{
    Auth.configure({ users });
}

export function firstNameOf(user: AuthUser): string
{
    return user.firstName;
}

export async function signUp(): Promise<AuthUser>
{
    return await Auth.createUser({ email: 'ada@example.test', password: 'a password', firstName: 'Ada' });
}
`;

describe("userColumns() and the users table's types", () =>
{
    test("each framework column's row type, and the not-declared types, are pinned by the type check of this file", () =>
    {
        expect(typeof typedUses).toBe("function");
        expect(userColumns({ id: UserIdType.Uuid }).id.sqlType).toBe("uuid");
    });

    describe("through the real compiler, as an app's code", () =>
    {
        slowTest("a table with userColumns() spread in compiles: Auth.configure() takes it, and a user reads the app's own columns", async () =>
        {
            const result = await new GeneratedStubTypeChecker().check({
                "modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts": usersTableStub("...userColumns(),"),
                "modules/Users/UsersModuleWiring.ts": USERS_MODULE_STUB,
            });

            expect(result).toEqual({ outcome: "clean" });
        }, 60_000);

        slowTest("a table lacking a framework column is a compile error at Auth.configure(), naming the column to add", async () =>
        {
            const result = await new GeneratedStubTypeChecker().check({
                "modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts": usersTableStub(
                    "id: userColumns().id, email: citext().unique(), passwordHash: text().nullable(), sessionsInvalidatedStamp: userColumns().sessionsInvalidatedStamp,"
                ),
                "modules/Users/UsersModuleWiring.ts": USERS_MODULE_STUB,
            });
            const diagnostics = result.outcome === "failed" ? result.diagnostics : "";

            expect(diagnostics).toContain("These auth columns are missing or have another type:");
            expect(diagnostics).toContain("\"emailVerifiedAt\"");
            expect(diagnostics).toContain("UsersModuleWiring.ts");
        }, 60_000);

        slowTest("a framework column of another type is a compile error naming it: an address that may be null could name no user", async () =>
        {
            const result = await new GeneratedStubTypeChecker().check({
                "modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts": usersTableStub(
                    "...userColumns(), email: citext().nullable().unique(),"
                ),
                "modules/Users/UsersModuleWiring.ts": USERS_MODULE_STUB,
            });
            const diagnostics = result.outcome === "failed" ? result.diagnostics : "";

            expect(diagnostics).toContain("These auth columns are missing or have another type:");
            expect(diagnostics).toContain("\"email\"");
        }, 60_000);
    });
});
