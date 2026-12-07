import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import { HeldAuthRows } from "@voltis/modules/Testing/Internal/Auth/HeldAuthRows";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";

/**
 * One of the tables an auth live app installs that a case reads, by
 * what it holds: the users table, auth's tables of links and codes, and
 * the sessions table, whose rows name the user each session is signed
 * in as.
 */
export const AuthLiveTable = {
    Users: "users",
    ResetTokens: AuthSettings.DEFAULT_RESET_TOKENS_TABLE_NAME,
    MagicLinks: AuthSettings.DEFAULT_MAGIC_LINKS_TABLE_NAME,
    VerificationCodes: AuthSettings.DEFAULT_VERIFICATION_CODES_TABLE_NAME,
    Sessions: "sessions",
} as const;

export type AuthLiveTable = typeof AuthLiveTable[keyof typeof AuthLiveTable];

/** A row as the server holds it, read through the admin connection. */
export type StoredAuthRow = Readonly<Record<string, unknown>>;

/**
 * Reads auth's tables in a live test file's schema as the server holds them,
 * through the harness's admin connection, and changes them as nothing
 * an app's request does can, for the live cases that need the database
 * in a state its clock or another writer would bring about:
 *
 * - it moves a row's own times, so a case judged by the database's
 *   clock (a link's expiry, the gap between two codes, the prune) ages
 *   a row instead of waiting;
 * - it writes a user's address, retires the user or deletes their row
 *   with plain SQL, as an app's own code could, so a case reaches what
 *   auth does with a row it did not change itself;
 * - it holds rows, or a whole table, locked from a transaction of its
 *   own (`HeldAuthRows`), so requests made at once can be lined up at
 *   the lock they take.
 *
 * Every table is the one its setting names when left out, in the
 * harness's schema, which is where an auth live app installs them. A
 * row comes back as the admin connection hands it back, untyped by any
 * declaration: an `int8` as its digits, a time as the driver gives it.
 */
export class AuthLiveStore
{
    public static readonly displayName: string = "AuthLiveStore";

    public constructor(private readonly harness: LiveDatabaseHarness) {}

    /** Every row of `table`, ordered by its id. */
    public async rowsOf(table: AuthLiveTable): Promise<readonly StoredAuthRow[]>
    {
        return (await this.harness.adminExecute(`select * from ${this.harness.qualifiedName(table)} order by id`)).rows;
    }

    /** Every row of `table` whose user is `userId`, matched as `ageRowsOf()` matches them, ordered by its id. */
    public async rowsOfUser(table: AuthLiveTable, userId: string | number): Promise<readonly StoredAuthRow[]>
    {
        return (await this.harness.adminExecute(
            `select * from ${this.harness.qualifiedName(table)} where "${AuthLiveStore.userColumnOf(table)}"::text = $1::text order by id`,
            [String(userId)]
        )).rows;
    }

    /** How many rows `table` holds. */
    public async rowCount(table: AuthLiveTable): Promise<number>
    {
        const rowCount: unknown = (await this.harness.adminExecute(
            `select count(*)::int as row_count from ${this.harness.qualifiedName(table)}`
        )).rows[0]?.["row_count"];

        if (typeof rowCount !== "number")
        {
            throw new Error(`Counting the rows of ${this.harness.qualifiedName(table)} returned no count.`);
        }

        return rowCount;
    }

    /** How many session rows are signed in as `userId`. */
    public async sessionCountOf(userId: string | number): Promise<number>
    {
        return (await this.rowsOfUser(AuthLiveTable.Sessions, userId)).length;
    }

    /** The users row whose address is `emailAddress`, or `null` when there is none, retired rows included. */
    public async userByEmail(emailAddress: string): Promise<StoredAuthRow | null>
    {
        const result = await this.harness.adminExecute(
            `select * from ${this.harness.qualifiedName(AuthLiveTable.Users)} where email = $1`,
            [emailAddress]
        );

        return result.rows[0] ?? null;
    }

    /**
     * Moves the time columns `columnNames` of every row of `table` whose
     * user is `userId` back by `age`, as if that much time had passed on
     * the database's clock since each was written. A users row is matched
     * by its own id. Answers how many rows were moved.
     */
    public async ageRowsOf(table: AuthLiveTable, userId: string | number, columnNames: readonly string[], age: Duration): Promise<number>
    {
        if (columnNames.length === 0)
        {
            throw new Error("AuthLiveStore.ageRowsOf() was given no column to move.");
        }

        const assignments = columnNames
            .map((columnName) => `"${columnName}" = "${columnName}" - make_interval(secs => $2::double precision / 1000)`)
            .join(", ");
        const result = await this.harness.adminExecute(
            `update ${this.harness.qualifiedName(table)} set ${assignments} where "${AuthLiveStore.userColumnOf(table)}"::text = $1::text`,
            [String(userId), age.toMilliseconds()]
        );

        if (result.affectedCount === null)
        {
            throw new Error(`Moving the times of ${this.harness.qualifiedName(table)} returned no count of the rows moved.`);
        }

        return result.affectedCount;
    }

    /**
     * Writes `emailAddress` on the user's row with a plain `UPDATE`, as
     * an app's own SQL could, so none of what auth does on a change of
     * address happens: the user's links and codes are left, and the
     * sessions-invalidated stamp is not replaced. Fails loud when no row
     * is the user's.
     */
    public async moveUserAddress(userId: string | number, emailAddress: string): Promise<void>
    {
        await this.updateOneUserRow(userId, "email = $2", [emailAddress]);
    }

    /**
     * Retires the user with a plain `UPDATE` of `deleted_at`, as an app
     * that keeps retired rows could, so the user's links and codes are
     * left in place. Fails loud when no row is the user's.
     */
    public async retireUser(userId: string | number): Promise<void>
    {
        await this.updateOneUserRow(userId, "deleted_at = now()", []);
    }

    /**
     * Deletes the user's row with a plain `DELETE`, as an app's own SQL
     * could, so none of what auth does when it deletes a user happens:
     * no session is revoked, since the sessions table holds no key to the
     * users table and keeps the user's rows, and no event is dispatched.
     * The user's links and codes go with the row, through the foreign
     * keys of auth's tables. Fails loud when no row is the user's.
     */
    public async deleteUserRow(userId: string | number): Promise<void>
    {
        const result = await this.harness.adminExecute(
            `delete from ${this.harness.qualifiedName(AuthLiveTable.Users)} where id::text = $1::text`,
            [String(userId)]
        );

        if (result.affectedCount !== 1)
        {
            throw new Error(`Deleting the users row of user ${String(userId)} deleted ${String(result.affectedCount)} rows, not one.`);
        }
    }

    /**
     * Locks the rows of `table` whose user is `userId`, matched as
     * `ageRowsOf()` matches them, with `SELECT … FOR UPDATE` in a
     * transaction of a connection of its own, and keeps them locked
     * until the hold it answers is released. A request that locks one of
     * them meanwhile waits behind the hold. Fails loud, and keeps
     * nothing open, when no row is locked.
     */
    public async holdRowsOf(table: AuthLiveTable, userId: string | number): Promise<HeldAuthRows>
    {
        const connection = await this.harness.openConnection();

        try
        {
            await connection.execute({ text: "begin", parameters: [] });

            const lockedRows = await connection.execute({
                text: `select 1 from ${this.harness.qualifiedName(table)} where "${AuthLiveStore.userColumnOf(table)}"::text = $1::text for update`,
                parameters: [String(userId)],
            });

            if (lockedRows.rows.length === 0)
            {
                throw new Error(`Holding the rows of ${this.harness.qualifiedName(table)} for user ${String(userId)} locked none, so nothing would wait behind the hold.`);
            }

            return new HeldAuthRows(this.harness, connection, lockedRows.rows.length);
        }
        catch (holdFailure)
        {
            await connection.close();

            throw holdFailure;
        }
    }

    /**
     * Locks the whole of `table` against writes, with `LOCK TABLE … IN
     * SHARE ROW EXCLUSIVE MODE` in a transaction of a connection of its
     * own, and keeps it locked until the hold it answers is released. A
     * request that inserts, updates or deletes a row of it meanwhile
     * waits behind the hold, while a read goes on. It is for requests
     * that each write a row the table does not hold yet, such as
     * sign-ups, which no lock on a row can line up.
     */
    public async holdTable(table: AuthLiveTable): Promise<HeldAuthRows>
    {
        const connection = await this.harness.openConnection();

        try
        {
            await connection.execute({ text: "begin", parameters: [] });
            await connection.execute({ text: `lock table ${this.harness.qualifiedName(table)} in share row exclusive mode`, parameters: [] });

            return new HeldAuthRows(this.harness, connection, 0);
        }
        catch (holdFailure)
        {
            await connection.close();

            throw holdFailure;
        }
    }

    /** The column a row of `table` names its user by: the users table's own id, and every other table's `user_id`. */
    private static userColumnOf(table: AuthLiveTable): string
    {
        return table === AuthLiveTable.Users ? "id" : "user_id";
    }

    private async updateOneUserRow(userId: string | number, assignment: string, values: readonly string[]): Promise<void>
    {
        const result = await this.harness.adminExecute(
            `update ${this.harness.qualifiedName(AuthLiveTable.Users)} set ${assignment} where id::text = $1::text`,
            [String(userId), ...values]
        );

        if (result.affectedCount !== 1)
        {
            throw new Error(`Writing ${assignment} on the users row of user ${String(userId)} changed ${String(result.affectedCount)} rows, not one.`);
        }
    }
}
