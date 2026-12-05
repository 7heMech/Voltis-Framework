import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { userColumns } from "@voltis/modules/Auth/Schema/Helpers/userColumns";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { ConfigurableUsersTable } from "@voltis/modules/Auth/Types/ConfigurableUsersTable";
import type { NewUser } from "@voltis/modules/Auth/Types/NewUser";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import { Instant } from "@voltis/modules/DateTime/Instant";

/** A row of the `bigint` table. */
export type TestUserRow = InferRow<typeof TestUsersTable.bigint>;

/** A row of the uuid table. */
export type TestUuidUserRow = InferRow<typeof TestUsersTable.uuid>;

/** The document the `withDocuments` table keeps in its `preferences` column, nested so a case can read its depth. */
export type TestUserPreferences = {
    readonly theme: string;
    readonly panels: readonly { readonly name: string; readonly isOpen: boolean }[];
};

/** A row of the `withDocuments` table. */
export type TestDocumentsUserRow = InferRow<typeof TestUsersTable.withDocuments>;

/** What a new user of the `bigint` table is given: its insert, without the framework's columns, and a password. */
export type TestNewUser = Omit<InferInsert<typeof TestUsersTable.bigint>, "id" | "passwordHash" | "emailVerifiedAt" | "sessionsInvalidatedStamp">
    & { readonly password?: string };

/** One of the forms of the test users table. */
export type TestUsersTableForm =
    | typeof TestUsersTable.bigint
    | typeof TestUsersTable.uuid
    | typeof TestUsersTable.withSoftDeletes
    | typeof TestUsersTable.withDocuments;

/** What a case may set on a users row the fake database holds; everything else is the default `heldRow()` gives. */
export type HeldUserRowValues = {
    readonly id?: number | string;
    readonly email?: string;
    readonly passwordHash?: string | null;
    readonly emailVerifiedAt?: Instant | null;
    readonly sessionsInvalidatedStamp?: string;
    readonly firstName?: string;
    readonly lastName?: string | null;
    readonly deletedAt?: Instant | null;

    /** The `withDocuments` table's document; the row has no such cell when omitted. */
    readonly preferences?: TestUserPreferences | null;

    /** The `withDocuments` table's bytes; the row has no such cell when omitted. */
    readonly avatar?: Uint8Array | null;
};

/**
 * The users tables the Auth module's tests configure it with, and the one
 * place a test reaches the module's user types through.
 *
 * Each form is a declaration only, made with `table()`, and holds no
 * rows. Where the rows live is the database a suite binds: the fake
 * database, in memory, for the unit and integration suites, which hold
 * rows built by `heldRow()`, and Postgres for the live tier, whose app
 * installs the `withSoftDeletes` form as its real users table.
 *
 * No test declares a users table to `AuthTypes`: the framework's source
 * and tests are type-checked as one program, so a declaration in a test
 * would change the types every source file is checked under, and two
 * would collide. With none declared, `NewUser` and `AuthUser` read as
 * `UsersTableNotDeclared`, so a test hands a table to `Auth.configure()`
 * with `forAuthConfigure()`, builds a new user with `newUser()` and reads
 * a user the module hands back with `rowOf()`. Each holds the one cast
 * between the table's own types and the module's.
 */
export class TestUsersTable
{
    public static readonly displayName: string = "TestUsersTable";

    /** The name every form of the table is declared under. */
    public static readonly TABLE_NAME: string = "users";

    /** The moment `heldRow()` dates a row's timestamps at when a case names none. */
    public static readonly STORED_AT: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

    /** The stamp `heldRow()` gives a row when a case names none, in the shape the database fills the column with. */
    public static readonly STORED_STAMP: string = "6f1d2c3b-4a5e-4f60-8b7a-9c0d1e2f3a4b";

    /** The users table with a `bigint` key: the framework's columns, two of the app's own and the timestamps. */
    public static readonly bigint = table("users", {
        ...userColumns(),
        firstName: text(),
        lastName: text().nullable(),
        ...timestamps(),
    }, { timestamps: true });

    /** The same table with a uuid key. */
    public static readonly uuid = table("users", {
        ...userColumns({ id: UserIdType.Uuid }),
        firstName: text(),
        lastName: text().nullable(),
        ...timestamps(),
    }, { timestamps: true });

    /** The table with a `bigint` key whose deleted users are kept, retired, as both shipped apps keep theirs. */
    public static readonly withSoftDeletes = table("users", {
        ...userColumns(),
        firstName: text(),
        lastName: text().nullable(),
        ...timestamps(),
        ...softDeletes(),
    }, { timestamps: true, softDeletes: true });

    /**
     * The table with a `bigint` key and two columns of the app's own whose
     * values are not text: a `jsonb` document and `bytea` bytes.
     */
    public static readonly withDocuments = table("users", {
        ...userColumns(),
        firstName: text(),
        lastName: text().nullable(),
        preferences: jsonb<TestUserPreferences>().nullable(),
        avatar: bytea().nullable(),
        ...timestamps(),
    }, { timestamps: true });

    /** The form of the table whose key is `userIdType`, as the session's `userIdType` names it. */
    public static withKey(userIdType: UserIdType): typeof TestUsersTable.bigint | typeof TestUsersTable.uuid
    {
        return userIdType === UserIdType.Uuid ? TestUsersTable.uuid : TestUsersTable.bigint;
    }

    /** `usersTable` as the users table `Auth.configure()` takes. */
    public static forAuthConfigure(usersTable: TestUsersTableForm): ConfigurableUsersTable
    {
        return usersTable as unknown as ConfigurableUsersTable;
    }

    /** `values` as the module's `NewUser`, for `Auth.createUser()`. */
    public static newUser(values: TestNewUser): NewUser
    {
        return values as unknown as NewUser;
    }

    /** A user the module handed back, read as a row of the `bigint` table, without the two columns it never hands back. */
    public static rowOf(user: AuthUser | null): Readonly<Omit<TestUserRow, "passwordHash" | "sessionsInvalidatedStamp">>
    {
        if (user === null)
        {
            throw new Error("TestUsersTable.rowOf() was given null: the module handed back no user.");
        }

        return user as unknown as Readonly<Omit<TestUserRow, "passwordHash" | "sessionsInvalidatedStamp">>;
    }

    /** A user the module handed back from the `withDocuments` table, read as its row, without the two columns it never hands back. */
    public static rowWithDocumentsOf(user: AuthUser | null): Readonly<Omit<TestDocumentsUserRow, "passwordHash" | "sessionsInvalidatedStamp">>
    {
        return TestUsersTable.rowOf(user) as unknown as Readonly<Omit<TestDocumentsUserRow, "passwordHash" | "sessionsInvalidatedStamp">>;
    }

    /**
     * An object an app built itself and hands the module as a user, such
     * as `{ id: 1 }`, which the module's user type refuses: for a case
     * about a call given a user the module never read.
     */
    public static appBuiltUser(properties: object): AuthUser
    {
        return properties as unknown as AuthUser;
    }

    /**
     * A users row as the fake database holds it, keyed by column name as
     * the database stores them. The defaults are a verified user with no
     * password, id 1, stamped and dated at `STORED_AT`.
     */
    public static heldRow(values: HeldUserRowValues = {}): DatabaseRow
    {
        const row: Record<string, unknown> = {
            id: values.id ?? 1,
            email: values.email ?? "ada@example.test",
            password_hash: values.passwordHash ?? null,
            email_verified_at: values.emailVerifiedAt === undefined ? TestUsersTable.STORED_AT : values.emailVerifiedAt,
            sessions_invalidated_stamp: values.sessionsInvalidatedStamp ?? TestUsersTable.STORED_STAMP,
            first_name: values.firstName ?? "Ada",
            last_name: values.lastName ?? null,
            created_at: TestUsersTable.STORED_AT,
            updated_at: TestUsersTable.STORED_AT,
        };

        if (values.deletedAt !== undefined)
        {
            row["deleted_at"] = values.deletedAt;
        }

        if (values.preferences !== undefined)
        {
            row["preferences"] = values.preferences;
        }

        if (values.avatar !== undefined)
        {
            row["avatar"] = values.avatar;
        }

        return row as DatabaseRow;
    }
}
