import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { AuthTableInspector } from "@voltis/modules/Auth/Install/AuthTableInspector";
import { AuthTableInstaller } from "@voltis/modules/Auth/Install/AuthTableInstaller";
import type { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import { MissingAuthTable } from "@voltis/modules/Auth/Internal/MissingAuthTable";
import type { AuthTableNames } from "@voltis/modules/Auth/Types/AuthTableNames";
import type { FrameworkUsersTable } from "@voltis/modules/Auth/Types/FrameworkUsersTable";
import type { LockedUserRow } from "@voltis/modules/Auth/Types/LockedUserRow";
import type { StoredUserRow } from "@voltis/modules/Auth/Types/StoredUserRow";
import type { UserCredentials } from "@voltis/modules/Auth/Types/UserCredentials";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { sql } from "@voltis/modules/Database/Query/Helpers/sql";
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
 * - **A change to a user's links and codes is made under a lock on the
 *   user's row,** taken first, by `lockRow()`. Two requests for one
 *   user therefore take turns, and every such transaction takes its
 *   locks in one order, the user's row and then the link or code rows,
 *   so no two of them can wait on each other.
 */
export class UsersTable
{
    public static readonly displayName: string = "UsersTable";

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

    /**
     * What creates the table in the database, with the three tables of
     * links and codes that refer to it, for `auth:install-tables`.
     */
    public async tableInstaller(tableNames: AuthTableNames): Promise<AuthTableInstaller>
    {
        return new AuthTableInstaller(await this.database.connectionNamed(await this.connectionName()), this.definition, tableNames);
    }

    /**
     * What reads whether the table, and the three tables of links and
     * codes, are in the database, for `Auth.installationStatus()`.
     */
    public async tableInspector(tableNames: AuthTableNames): Promise<AuthTableInspector>
    {
        return new AuthTableInspector(await this.database.connectionNamed(await this.connectionName()), this.definition, tableNames);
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

        return await MissingAuthTable.naming(this.definition.name, async () => await connection.insert(users)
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

        return await MissingAuthTable.naming(this.definition.name, async () => await connection.from(users)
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

        return await MissingAuthTable.naming(this.definition.name, async () => await connection.from(users)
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

        return await MissingAuthTable.naming(this.definition.name, async () => await everyRow.exists());
    }

    /**
     * Whether a row other than this user's holds the address, a retired
     * user's included: such an address cannot be given to the user.
     */
    public async isEmailHeldByAnotherUser(userId: SessionUserId, emailAddress: string): Promise<boolean>
    {
        const users = this.table;
        const connection = await this.writeConnection();
        const byAddress = connection.from(users)
            .where(users.email.eq(emailAddress))
            .where(users.id.ne(UsersTable.idCellOf(userId)));
        const everyRow = this.retiresRows ? byAddress.withTrashed() : byAddress;

        return await MissingAuthTable.naming(this.definition.name, async () => await everyRow.exists());
    }

    /**
     * What a sign-in needs of the user with this address: the id, the hash
     * and the sessions-invalidated stamp, in one read.
     */
    public async credentialsByEmail(emailAddress: string): Promise<UserCredentials | null>
    {
        const users = this.table;

        const connection = await this.writeConnection();

        return await MissingAuthTable.naming(this.definition.name, async () => await connection.from(users)
            .select(users.id, users.passwordHash, users.sessionsInvalidatedStamp)
            .where(users.email.eq(emailAddress))
            .first());
    }

    /** What checking a password needs of the user with this id, in one read. */
    public async credentialsById(userId: SessionUserId): Promise<UserCredentials | null>
    {
        const users = this.table;

        const connection = await this.writeConnection();

        return await MissingAuthTable.naming(this.definition.name, async () => await connection.from(users)
            .select(users.id, users.passwordHash, users.sessionsInvalidatedStamp)
            .where(users.id.eq(UsersTable.idCellOf(userId)))
            .first());
    }

    /**
     * The sessions-invalidated stamp of each user among `userIds` who
     * still has a live row, keyed by the id as text. A user who is
     * deleted or retired is not in the answer. One read, for the
     * recheck of open streams.
     */
    public async stampsOfLiveUsers(userIds: readonly SessionUserId[]): Promise<ReadonlyMap<string, string>>
    {
        const readableIds = [...new Set(userIds.filter((userId) => this.isReadableId(userId)).map((userId) => UsersTable.idCellOf(userId)))];

        if (readableIds.length === 0)
        {
            return new Map();
        }

        const users = this.table;
        const connection = await this.writeConnection();
        const rows = await MissingAuthTable.naming(this.definition.name, async () => await connection.from(users)
            .select(users.id, users.sessionsInvalidatedStamp)
            .where(users.id.in(readableIds))
            .get());

        return new Map(rows.map((row) => [String(row.id), row.sessionsInvalidatedStamp]));
    }

    /**
     * Runs `work` in a transaction of its own on the users table's
     * connection, and answers what it returns. Statements made on that
     * connection while it runs are part of the transaction, and an
     * error thrown from `work` rolls every one of them back.
     */
    public async transaction<ResultType>(work: () => Promise<ResultType>): Promise<ResultType>
    {
        const connection = await this.database.connectionNamed(await this.connectionName());

        return await connection.transaction(async () => await work());
    }

    /**
     * Runs `work` in a transaction of its own that first locks the
     * user's row, and hands it that row, or `null` when no live row has
     * the id. The lock is held until `work` returns, so another request
     * that locks the same user waits for it.
     */
    public async lockRow<ResultType>(
        userId: unknown,
        work: (lockedUser: LockedUserRow | null) => Promise<ResultType>
    ): Promise<ResultType>
    {
        return await this.transaction(async () => await work(this.isReadableId(userId) ? await this.readRowForUpdate(userId) : null));
    }

    /**
     * Updates a locked user's row to a new password hash, in place of
     * whatever hash it held, and answers the user's
     * sessions-invalidated stamp as the same statement left it. No
     * current password is checked: it is for a reset or first-password
     * link and for `Passwords.set()`. The user's own change goes through
     * `changePasswordHash()`, which writes only while the row holds the
     * hash their current password was checked against.
     *
     * The stamp is replaced with a new one when the change ends the
     * user's sessions, and the address is marked verified when the
     * change proves the mailbox, each in the statement that writes the
     * hash.
     */
    public async updatePasswordHash(
        lockedUser: LockedUserRow,
        newHash: string,
        options: { readonly replacesSessionsInvalidatedStamp: boolean; readonly marksEmailVerified: boolean }
    ): Promise<string>
    {
        const users = this.table;
        const connection = await this.writeConnection();

        const updatedRow = await MissingAuthTable.naming(this.definition.name, async () => await connection.update(users)
            .set({
                passwordHash: newHash,
                ...(options.replacesSessionsInvalidatedStamp ? { sessionsInvalidatedStamp: UsersTable.newStamp() } : {}),
                ...(options.marksEmailVerified ? { emailVerifiedAt: Clock.now() } : {}),
            })
            .where(users.id.eq(UsersTable.idCellOf(lockedUser.id)))
            .returning(users.sessionsInvalidatedStamp)
            .firstOrFail());

        return updatedRow.sessionsInvalidatedStamp;
    }

    /**
     * Updates a locked user's row to the new email address, in place of
     * the one it held, and answers the user's sessions-invalidated
     * stamp as the same statement left it. The address's verified state
     * is written with it: marked verified when the change proved the
     * address, and cleared otherwise, since nobody has proved the new
     * one. The stamp is replaced with a new one when the change ends
     * the user's sessions.
     *
     * An address another row holds makes the database refuse the
     * statement, with `UniqueViolationError`, and the transaction
     * around it is rolled back.
     */
    public async updateEmailAddress(
        lockedUser: LockedUserRow,
        newEmailAddress: string,
        options: { readonly marksEmailVerified: boolean; readonly replacesSessionsInvalidatedStamp: boolean }
    ): Promise<string>
    {
        const users = this.table;
        const connection = await this.writeConnection();

        const updatedRow = await MissingAuthTable.naming(this.definition.name, async () => await connection.update(users)
            .set({
                email: newEmailAddress,
                emailVerifiedAt: options.marksEmailVerified ? Clock.now() : null,
                ...(options.replacesSessionsInvalidatedStamp ? { sessionsInvalidatedStamp: UsersTable.newStamp() } : {}),
            })
            .where(users.id.eq(UsersTable.idCellOf(lockedUser.id)))
            .returning(users.sessionsInvalidatedStamp)
            .firstOrFail());

        return updatedRow.sessionsInvalidatedStamp;
    }

    /**
     * Stores `newHash` for a user whose stored hash is still
     * `verifiedHash`, replacing the sessions-invalidated stamp in the
     * same statement when the change ends the user's other sessions.
     * Answers the stamp as that statement left it, or `null` when no
     * row was changed: the password was changed by another request
     * since it was verified, or the user is gone.
     */
    public async changePasswordHash(
        userId: SessionUserId,
        verifiedHash: string,
        newHash: string,
        replacesSessionsInvalidatedStamp: boolean
    ): Promise<string | null>
    {
        const users = this.table;
        const liveRowsOnly = this.liveRowCondition();
        const update = (await this.writeConnection()).update(users)
            .set({
                passwordHash: newHash,
                ...(replacesSessionsInvalidatedStamp ? { sessionsInvalidatedStamp: UsersTable.newStamp() } : {}),
            })
            .where(users.id.eq(UsersTable.idCellOf(userId)))
            .where(users.passwordHash.eq(verifiedHash));

        const guardedUpdate = liveRowsOnly === null ? update : update.where(liveRowsOnly);
        const updatedRow = await MissingAuthTable.naming(this.definition.name, 
            async () => await guardedUpdate.returning(users.sessionsInvalidatedStamp).first()
        );

        return updatedRow === null ? null : updatedRow.sessionsInvalidatedStamp;
    }

    /**
     * Marks a locked user's address verified, and answers whether that
     * changed the row: an address already verified is left as it is.
     */
    public async markEmailVerified(lockedUser: LockedUserRow): Promise<boolean>
    {
        const users = this.table;
        const connection = await this.writeConnection();

        return await MissingAuthTable.naming(this.definition.name, async () => await connection.update(users)
            .set({ emailVerifiedAt: Clock.now() })
            .where(users.id.eq(UsersTable.idCellOf(lockedUser.id)))
            .where(users.emailVerifiedAt.isNull())
            .execute()) === 1;
    }

    /**
     * Stores `newHash` for a user whose stored hash is still
     * `verifiedHash`, the one a password was just checked against, and
     * answers whether it did. A password set a moment before is
     * therefore never overwritten.
     */
    public async replacePasswordHash(userId: SessionUserId, verifiedHash: string, newHash: string): Promise<boolean>
    {
        return await this.changePasswordHash(userId, verifiedHash, newHash, false) !== null;
    }

    /**
     * Deletes a user's row, or retires it when the table has soft
     * deletes and `hardDelete` is `false`, and answers the id of the
     * row it removed, or `null` when there was no row to remove: no
     * live row for a retirement, and no row at all for a delete.
     *
     * The id answered is the one the table holds, which the session
     * store and the events are given: a caller's spelling of it, such
     * as an integer written as text, finds the row and is no id a
     * session was ever attached under.
     */
    public async remove(userId: SessionUserId, removal: { readonly hardDelete: boolean }): Promise<SessionUserId | null>
    {
        const users = this.table;
        const connection = await this.writeConnection();
        const softDeleteProperty = this.definition.softDeleteColumn;

        // A delete names its row by id alone, so it removes a retired
        // user's row as it does a live one.
        if (softDeleteProperty === null || removal.hardDelete)
        {
            const deletedRow = await MissingAuthTable.naming(this.definition.name, async () => await connection.delete(users)
                .where(users.id.eq(UsersTable.idCellOf(userId)))
                .returning(users.id)
                .first());

            return deletedRow === null ? null : deletedRow.id;
        }

        const retiredAt: Instant = Clock.now();
        const retiredRow = await MissingAuthTable.naming(this.definition.name, async () => await connection.update(users)
            .set({ [softDeleteProperty]: retiredAt } as unknown as FrameworkUsersTable["$update"])
            .where(users.id.eq(UsersTable.idCellOf(userId)))
            .where(users.$column(softDeleteProperty as keyof FrameworkUsersTable["$definitions"] & string).isNull())
            .returning(users.id)
            .first());

        return retiredRow === null ? null : retiredRow.id;
    }

    /**
     * The user's row, read under a lock that lasts until the
     * transaction around the read ends, or `null` when no live row has
     * the id. Whether the account has a password is asked of the
     * database, so the hash itself is not read.
     */
    private async readRowForUpdate(userId: SessionUserId): Promise<LockedUserRow | null>
    {
        const users = this.table;
        const connection = await this.writeConnection();

        const lockedRow = await MissingAuthTable.naming(this.definition.name, async () => await connection.from(users)
            .select(
                users.id,
                users.email,
                users.emailVerifiedAt,
                users.sessionsInvalidatedStamp,
                sql<boolean>`${users.passwordHash} is not null`.as("hasPassword")
            )
            .where(users.id.eq(UsersTable.idCellOf(userId)))
            .lockForUpdate()
            .first());

        if (lockedRow === null)
        {
            return null;
        }

        return {
            id: lockedRow.id,
            emailAddress: lockedRow.email,
            emailVerifiedAt: lockedRow.emailVerifiedAt,
            hasPassword: lockedRow.hasPassword,
            sessionsInvalidatedStamp: lockedRow.sessionsInvalidatedStamp,
        };
    }

    /** A new sessions-invalidated stamp, which the database makes: the text of a random UUID. */
    private static newStamp()
    {
        return sql<string>`gen_random_uuid()::text`;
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
     * The write side of the connection the users table is on. The Auth
     * module's own tables of links and codes are on the same
     * connection, and are read and written through this too.
     */
    public async writeConnection(): Promise<DatabaseConnection["write"]>
    {
        return (await this.database.connectionNamed(await this.connectionName())).write;
    }
}
