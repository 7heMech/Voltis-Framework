import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";

/** One of auth's tables of links and codes, by what it holds. */
export const AuthLiveTable = {
    Users: "users",
    ResetTokens: AuthSettings.DEFAULT_RESET_TOKENS_TABLE_NAME,
    MagicLinks: AuthSettings.DEFAULT_MAGIC_LINKS_TABLE_NAME,
    VerificationCodes: AuthSettings.DEFAULT_VERIFICATION_CODES_TABLE_NAME,
} as const;

export type AuthLiveTable = typeof AuthLiveTable[keyof typeof AuthLiveTable];

/** A row as the server holds it, read through the admin connection. */
export type StoredAuthRow = Readonly<Record<string, unknown>>;

/**
 * Reads auth's tables in a live file's schema as the server holds them,
 * through the harness's admin connection, and moves a row's own times,
 * so a case judged by the database's clock (a link's expiry, the gap
 * between two codes, the prune) ages a row instead of waiting.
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
        const userColumn = table === AuthLiveTable.Users ? "id" : "user_id";
        const result = await this.harness.adminExecute(
            `update ${this.harness.qualifiedName(table)} set ${assignments} where "${userColumn}"::text = $1::text`,
            [String(userId), age.toMilliseconds()]
        );

        if (result.affectedCount === null)
        {
            throw new Error(`Moving the times of ${this.harness.qualifiedName(table)} returned no count of the rows moved.`);
        }

        return result.affectedCount;
    }
}
