import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { FakeOrmAnswer, FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * Answers to the Auth module's own statements as Postgres gives them,
 * scripted on a `FakeOrmDatabase`, for the suites about passwords, links
 * and a change of address, and for a deleted user. The fake changes no
 * row an UPDATE or a DELETE names, and answers a DELETE with no row, so a
 * write that returns what it set, a link used up by its DELETE, a user
 * deleted or retired, and a user read after a write each need the answer
 * Postgres would give. Each method scripts only the
 * next matching statement. The live tier shows the same statements
 * against a real database.
 *
 * The fragments are what each statement's text holds, under the fixture
 * config's table names, and are public so a case can find the statement
 * it scripted among the ones sent.
 */
export class AuthStatementAnswers
{
    public static readonly displayName: string = "AuthStatementAnswers";

    /** The UPDATE that writes a user's password hash, which returns the sessions-invalidated stamp it set. */
    public static readonly PASSWORD_WRITE: string = 'update "users" set "password_hash"';

    /** The UPDATE that writes a user's new address, which returns the sessions-invalidated stamp the row then holds. */
    public static readonly ADDRESS_WRITE: string = 'update "users" set "email"';

    /** The read of one user's whole row by id, which the loader and every finder send. */
    public static readonly USER_READ_BY_ID: string = 'from "users" where "users"."id"';

    /** The DELETE that uses a reset link up, which returns the row it deleted when the link was usable. */
    public static readonly RESET_LINK_USE: string = 'delete from "reset_tokens" where "reset_tokens"."token_hash"';

    /** The DELETE that uses a magic link up, which returns the row it deleted when the link was usable. */
    public static readonly MAGIC_LINK_USE: string = 'delete from "magic_login_links" where "magic_login_links"."token_hash"';

    /** The DELETE `Auth.deleteUser()` sends, which returns the key of the row it deleted. */
    public static readonly USER_DELETE: string = 'delete from "users"';

    /** The UPDATE that retires a user on a table with soft deletes, which returns the key of the row it retired. */
    public static readonly USER_RETIREMENT: string = 'update "users" set "deleted_at"';

    /** Answers the next password write as Postgres does: one row written, returning `stampAfterWrite`. */
    public static passwordWritten(database: FakeOrmDatabase, stampAfterWrite: string): void
    {
        database.reshapeAnswerToNextStatementContaining(AuthStatementAnswers.PASSWORD_WRITE, () => AuthStatementAnswers.oneCell(stampAfterWrite));
    }

    /** Answers the next address write as Postgres does: one row written, returning `stampAfterWrite`. */
    public static addressWritten(database: FakeOrmDatabase, stampAfterWrite: string): void
    {
        database.reshapeAnswerToNextStatementContaining(AuthStatementAnswers.ADDRESS_WRITE, () => AuthStatementAnswers.oneCell(stampAfterWrite));
    }

    /**
     * Answers the next read of a user's row with `stamp` in place of the
     * stamp `TestUsersTable.heldRow()` gives by default: the row as a
     * write that replaced the stamp left it.
     */
    public static nextUserReadWithStamp(database: FakeOrmDatabase, stamp: string): void
    {
        database.reshapeAnswerToNextStatementContaining(AuthStatementAnswers.USER_READ_BY_ID, (answer) => ({
            ...answer,
            rows: answer.rows.map((row) => Object.fromEntries(
                Object.entries(row).map(([alias, cell]) => [alias, cell === TestUsersTable.STORED_STAMP ? stamp : cell])
            ) as DatabaseRow),
        }));
    }

    /** Answers the next use of a reset link as Postgres does for a link that was usable: the one row its DELETE removed. */
    public static resetLinkUsable(database: FakeOrmDatabase): void
    {
        database.reshapeAnswerToNextStatementContaining(AuthStatementAnswers.RESET_LINK_USE, () => AuthStatementAnswers.oneCell("used-link-row"));
    }

    /** Answers the next use of a magic link as Postgres does for a link that was usable: the one row its DELETE removed. */
    public static magicLinkUsable(database: FakeOrmDatabase): void
    {
        database.reshapeAnswerToNextStatementContaining(AuthStatementAnswers.MAGIC_LINK_USE, () => AuthStatementAnswers.oneCell("used-link-row"));
    }

    /** Answers the next delete of a user as Postgres does when the row was there: one row deleted, returning its key, `storedId`. */
    public static userDeleted(database: FakeOrmDatabase, storedId: number | string): void
    {
        database.reshapeAnswerToNextStatementContaining(AuthStatementAnswers.USER_DELETE, () => AuthStatementAnswers.oneCell(storedId));
    }

    /** Answers the next retirement of a user as Postgres does when the row was live: one row retired, returning its key, `storedId`. */
    public static userRetired(database: FakeOrmDatabase, storedId: number | string): void
    {
        database.reshapeAnswerToNextStatementContaining(AuthStatementAnswers.USER_RETIREMENT, () => AuthStatementAnswers.oneCell(storedId));
    }

    /** An answer of one row holding one cell, `cell`, as a statement returning one column gives. */
    private static oneCell(cell: string | number): FakeOrmAnswer
    {
        return { rows: [{ c0: cell }], affectedCount: 1, columnNames: ["c0"] };
    }
}
