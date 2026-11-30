import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { AuthTableMissingError } from "@voltis/modules/Auth/Errors/AuthTableMissingError";
import { AuthTableInstaller } from "@voltis/modules/Auth/Install/AuthTableInstaller";
import type { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import type { FrameworkUsersTable } from "@voltis/modules/Auth/Types/FrameworkUsersTable";
import type { StoredUserRow } from "@voltis/modules/Auth/Types/StoredUserRow";
import type { UserCredentials } from "@voltis/modules/Auth/Types/UserCredentials";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { ColumnValueDomain } from "@voltis/modules/Database/Schema/ColumnValueDomain";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * The app's users table as the Auth module reads and writes it: the one
 * class that holds a statement against that table.
 *
 * - **Every statement goes through the query builder,** on the write
 *   side of the table's own connection, so a user is never read from a
 *   replica that has not caught up, and every value is bound.
 * - **No read that hands a row on selects the password hash.** The
 *   hash is read only with a user's credentials, to be checked.
 * - **A retired user is not found.** The builder leaves a retired row
 *   out of every read of a table with soft deletes, and the two
 *   updates here match live rows only.
 * - **A key outside the id column's domain runs no query,** since
 *   sending one could fail the statement, and a transaction with it.
 */
export class UsersTable
{
    public static readonly displayName: string = "UsersTable";

    /** What Postgres answers a statement that names a table it does not have. */
    private static readonly UNDEFINED_TABLE_SQL_STATE: string = "42P01";

    private readonly definition: TableDefinition;

    public constructor(
        private readonly table: FrameworkUsersTable,
        private readonly database: AuthDatabaseSource
    )
    {
        this.definition = table.$definition;
    }

    /** The table's name in the database. */
    public get name(): string
    {
        return this.definition.name;
    }

    /** The table's declaration, for the install command. */
    public get declaration(): TableDefinition
    {
        return this.definition;
    }

    /** The kind of key the table has. */
    public get idType(): UserIdType
    {
        return this.definition.column("id").definition.sqlType === "uuid" ? UserIdType.Uuid : UserIdType.Bigint;
    }

    /**
     * Whether rows are retired and kept, as a table with soft deletes
     * does, rather than deleted.
     */
    public get retiresRows(): boolean
    {
        return this.definition.softDeleteColumn !== null;
    }

    /** What creates the table in the database, for `auth:install-tables`. */
    public async tableInstaller(): Promise<AuthTableInstaller>
    {
        return new AuthTableInstaller(await this.database.connectionNamed(await this.connectionName()), this.definition);
    }

    /** The name of the connection the table is on. */
    public async connectionName(): Promise<string>
    {
        return await this.database.connectionNameFor(this.definition.connection);
    }

    /** Whether `candidate` is a value the id column can be compared with. */
    public isReadableId(candidate: unknown): candidate is SessionUserId
    {
        return ColumnValueDomain.judgeKeyInput(candidate, this.definition.column("id").definition.sqlType) === "readable";
    }

    /**
     * Inserts a user, and answers the new row without its hash. `null`
     * when the address is already a user's, a retired one's included:
     * the insert skips the row, so a taken address is an ordinary
     * answer that fails no transaction around the call.
     */
    public async insert(columnValues: Readonly<Record<string, unknown>>): Promise<StoredUserRow | null>
    {
        const users = this.table;

        const connection = await this.writeConnection();

        return await this.namingMissingTable(async () => await connection.insert(users)
            .values(columnValues as unknown as FrameworkUsersTable["$insert"])
            .onConflict(users.email)
            .doNothing()
            .returning(users.$except(users.passwordHash))
            .first());
    }

    public async findById(userId: SessionUserId): Promise<StoredUserRow | null>
    {
        const users = this.table;

        const connection = await this.writeConnection();

        return await this.namingMissingTable(async () => await connection.from(users)
            .select(users.$except(users.passwordHash))
            .where(users.id.eq(UsersTable.idCellOf(userId)))
            .first());
    }

    /**
     * The text of the statement `findById()` runs, for an error that
     * names it. It is compiled with a stand-in id, and the text holds a
     * placeholder where the id goes, so no id is ever part of it.
     */
    public async findByIdStatementText(): Promise<string>
    {
        const users = this.table;
        const standInId = this.idType === UserIdType.Uuid ? "00000000-0000-0000-0000-000000000000" : 0;

        return (await this.writeConnection()).from(users)
            .select(users.$except(users.passwordHash))
            .where(users.id.eq(UsersTable.idCellOf(standInId)))
            .toSql().text;
    }

    public async findByEmail(emailAddress: string): Promise<StoredUserRow | null>
    {
        const users = this.table;

        const connection = await this.writeConnection();

        return await this.namingMissingTable(async () => await connection.from(users)
            .select(users.$except(users.passwordHash))
            .where(users.email.eq(emailAddress))
            .first());
    }

    /**
     * Whether any row holds this address, a retired user's included. It
     * is what `createUser()` asks when its insert stored nothing, to
     * tell a taken address from an insert the table skipped.
     */
    public async hasRowWithEmail(emailAddress: string): Promise<boolean>
    {
        const users = this.table;
        const connection = await this.writeConnection();
        const byAddress = connection.from(users).where(users.email.eq(emailAddress));
        const everyRow = this.retiresRows ? byAddress.withTrashed() : byAddress;

        return await this.namingMissingTable(async () => await everyRow.exists());
    }

    /**
     * What a sign-in needs of the user with this address: the id, the hash
     * and the sessions-invalidated count, in one read.
     */
    public async credentialsByEmail(emailAddress: string): Promise<UserCredentials | null>
    {
        const users = this.table;

        const connection = await this.writeConnection();

        return await this.namingMissingTable(async () => await connection.from(users)
            .select(users.id, users.passwordHash, users.sessionsInvalidatedCount)
            .where(users.email.eq(emailAddress))
            .first());
    }

    /**
     * Stores `newHash` for a user whose stored hash is still
     * `verifiedHash`, the one a password was just checked against, and
     * answers whether it did. A password set a moment before is
     * therefore never overwritten.
     */
    public async replacePasswordHash(userId: SessionUserId, verifiedHash: string, newHash: string): Promise<boolean>
    {
        const users = this.table;
        const liveRowsOnly = this.liveRowCondition();
        const update = (await this.writeConnection()).update(users)
            .set({ passwordHash: newHash })
            .where(users.id.eq(UsersTable.idCellOf(userId)))
            .where(users.passwordHash.eq(verifiedHash));

        const guardedUpdate = liveRowsOnly === null ? update : update.where(liveRowsOnly);

        return await this.namingMissingTable(async () => await guardedUpdate.execute()) === 1;
    }

    /**
     * Deletes a user's row, or retires it when the table has soft
     * deletes, and answers the id of the row it removed, or `null` when
     * there was no live row to remove.
     *
     * The id answered is the one the table holds, which the session
     * store and the events are given: a caller's spelling of it, such
     * as an integer written as text, finds the row and is no id a
     * session was ever attached under.
     */
    public async remove(userId: SessionUserId): Promise<SessionUserId | null>
    {
        const users = this.table;
        const connection = await this.writeConnection();
        const softDeleteProperty = this.definition.softDeleteColumn;

        if (softDeleteProperty === null)
        {
            const deletedRow = await this.namingMissingTable(async () => await connection.delete(users)
                .where(users.id.eq(UsersTable.idCellOf(userId)))
                .returning(users.id)
                .first());

            return deletedRow === null ? null : deletedRow.id;
        }

        const retiredAt: Instant = Clock.now();
        const retiredRow = await this.namingMissingTable(async () => await connection.update(users)
            .set({ [softDeleteProperty]: retiredAt } as unknown as FrameworkUsersTable["$update"])
            .where(users.id.eq(UsersTable.idCellOf(userId)))
            .where(users.$column(softDeleteProperty as keyof FrameworkUsersTable["$definitions"] & string).isNull())
            .returning(users.id)
            .first());

        return retiredRow === null ? null : retiredRow.id;
    }

    /**
     * The condition a write adds so that it leaves a retired row alone, or
     * `null` when the table retires none.
     */
    private liveRowCondition(): ReturnType<ReturnType<FrameworkUsersTable["$column"]>["isNull"]> | null
    {
        const softDeleteProperty = this.definition.softDeleteColumn;

        return softDeleteProperty === null
            ? null
            : this.table.$column(softDeleteProperty as keyof FrameworkUsersTable["$definitions"] & string).isNull();
    }

    /**
     * The id as the statements' types take it. The column object that
     * binds it is the table's own, so a uuid is bound as a uuid.
     */
    private static idCellOf(userId: SessionUserId): number
    {
        return userId as number;
    }

    /**
     * Runs a statement, and names the users table when the database
     * does not have it: an app that declared the table and never
     * created it is told what to run, in place of the server's own
     * error.
     */
    private async namingMissingTable<ResultType>(runStatement: () => Promise<ResultType>): Promise<ResultType>
    {
        try
        {
            return await runStatement();
        }
        catch (failure)
        {
            if (failure instanceof QueryExecutionError && failure.sqlState === UsersTable.UNDEFINED_TABLE_SQL_STATE)
            {
                throw new AuthTableMissingError(this.definition.name, { cause: failure });
            }

            throw failure;
        }
    }

    private async writeConnection(): Promise<DatabaseConnection["write"]>
    {
        return (await this.database.connectionNamed(await this.connectionName())).write;
    }
}
