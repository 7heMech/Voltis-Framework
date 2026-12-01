import { VerificationCodeFormat } from "@voltis/modules/Auth/Codes/VerificationCodeFormat";
import { VerificationCodesTable } from "@voltis/modules/Auth/Codes/VerificationCodesTable";
import type { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import type { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { MissingAuthTable } from "@voltis/modules/Auth/Internal/MissingAuthTable";
import { UserIdReferenceColumn } from "@voltis/modules/Auth/Schema/UserIdReferenceColumn";
import type { CodeCheckOutcome } from "@voltis/modules/Auth/Types/CodeCheckOutcome";
import type { DeclaredVerificationCodesTable } from "@voltis/modules/Auth/Types/DeclaredVerificationCodesTable";
import type { IssuedCode } from "@voltis/modules/Auth/Types/IssuedCode";
import type { LockedUserRow } from "@voltis/modules/Auth/Types/LockedUserRow";
import type { NewVerificationCode } from "@voltis/modules/Auth/Types/NewVerificationCode";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { sql } from "@voltis/modules/Database/Query/Helpers/sql";
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { HashManager } from "@voltis/modules/Hashing/HashManager";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * The one class that reads and writes the table of email verification
 * codes.
 *
 * - **Only a code's hash is stored, made as a password's hash is.** A
 *   code is eight characters, short enough that a plain digest of it
 *   could be worked back to the code from a copy of the table. The
 *   password hasher makes each guess costly, as it does for a password.
 * - **A code works once,** and stops working after its last wrong try.
 *   A miss raises the code's count of wrong tries in one statement, and
 *   the try that reaches the limit deletes the code.
 * - **Every time is the database's own:** a code's expiry is computed
 *   in the statement that inserts it, and the gap between two codes and
 *   a code's expiry are judged against the database's clock.
 * - **Making and checking a code are done under a lock on the user's
 *   row,** which the caller takes first with `UsersTable.lockRow()`, so
 *   guesses made at the same time take turns and cannot pass the limit
 *   together. The methods that need it take the locked row.
 * - **Every statement goes through the query builder,** with every
 *   value bound, on the write side of the users table's connection.
 */
export class VerificationCodeStore
{
    public static readonly displayName: string = "VerificationCodeStore";

    private readonly codes: DeclaredVerificationCodesTable;

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly hashManager: HashManager,
        tableName: string,
        userIdType: UserIdType
    )
    {
        this.codes = VerificationCodesTable.declare(tableName, userIdType);
    }

    /**
     * A new code with the hash it is stored as. It is made before the
     * user's row is locked, since hashing takes a moment and the lock
     * should not be held for it.
     */
    public async makeCode(): Promise<NewVerificationCode>
    {
        const code = VerificationCodeFormat.generate();

        return { code: code, codeHash: await this.hashManager.make(code) };
    }

    /**
     * Whether a code for this purpose was made for the user less than
     * `resendAfterMs` ago.
     */
    public async wasIssuedWithin(userId: SessionUserId, purpose: VerificationCodePurpose, resendAfterMs: number): Promise<boolean>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        return await MissingAuthTable.naming(codes.$definition.name, async () => await connection.from(codes)
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(userId)))
            .where(codes.purpose.eq(purpose))
            .where(codes.createdAt.gt(now().minus(Duration.ofMilliseconds(resendAfterMs))))
            .exists());
    }

    /**
     * Stores a new code for a locked user: it replaces the user's
     * earlier codes for the purpose, and lasts `lifetimeMs`. Nothing is
     * stored when one was made less than `resendAfterMs` ago.
     */
    public async issue(
        lockedUser: LockedUserRow,
        purpose: VerificationCodePurpose,
        newCode: NewVerificationCode,
        lifetimeMs: number,
        resendAfterMs: number
    ): Promise<IssuedCode>
    {
        if (await this.wasIssuedWithin(lockedUser.id, purpose, resendAfterMs))
        {
            return { outcome: "too-soon" };
        }

        const codes = this.codes;
        const connection = await this.writeConnection();

        await connection.delete(codes)
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(lockedUser.id)))
            .where(codes.purpose.eq(purpose))
            .execute();

        const insertedCode = await connection.insert(codes)
            .values({
                id: Hasher.randomUuid(),
                userId: UserIdReferenceColumn.cellOf(lockedUser.id),
                purpose: purpose,
                email: lockedUser.emailAddress,
                codeHash: newCode.codeHash,
                expiresAt: now().plus(Duration.ofMilliseconds(lifetimeMs)),
            })
            .returning(codes.id, codes.expiresAt)
            .firstOrFail();

        return { outcome: "issued", codeId: insertedCode.id, expiresAt: insertedCode.expiresAt };
    }

    /**
     * Checks what a locked user typed against their newest code for the
     * purpose that still works: one that has not expired, has tries
     * left, and was mailed to the address they still have. `typedCode`
     * is a code's eight characters, as `VerificationCodeFormat` read
     * them.
     */
    public async checkTypedCode(
        lockedUser: LockedUserRow,
        purpose: VerificationCodePurpose,
        typedCode: string,
        maxAttempts: number
    ): Promise<CodeCheckOutcome>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        const usableCode = await MissingAuthTable.naming(codes.$definition.name, async () => await connection.from(codes)
            .select(codes.id, codes.codeHash)
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(lockedUser.id)))
            .where(codes.purpose.eq(purpose))
            .where(codes.email.eq(lockedUser.emailAddress))
            .where(codes.expiresAt.gt(now()))
            .where(codes.failedAttempts.lt(maxAttempts))
            .orderBy(codes.createdAt.desc())
            .limit(1)
            .first());

        if (usableCode === null)
        {
            return { outcome: "no-usable-code" };
        }

        if (await this.hashManager.verify(typedCode, usableCode.codeHash))
        {
            await this.deleteById(usableCode.id);

            return { outcome: "matched" };
        }

        const missedCode = await connection.update(codes)
            .set({ failedAttempts: sql<number>`${codes.failedAttempts} + 1` })
            .where(codes.id.eq(usableCode.id))
            .returning(codes.failedAttempts)
            .first();

        if (missedCode === null || missedCode.failedAttempts >= maxAttempts)
        {
            await this.deleteById(usableCode.id);

            return { outcome: "exhausted" };
        }

        return { outcome: "mismatched" };
    }

    /** Deletes one code, by its row's id. */
    public async deleteById(codeId: string): Promise<void>
    {
        const codes = this.codes;

        await (await this.writeConnection()).delete(codes).where(codes.id.eq(codeId)).execute();
    }

    /** Deletes every code of a user, whatever its purpose. */
    public async deleteEveryCodeOf(userId: SessionUserId): Promise<void>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        await MissingAuthTable.naming(codes.$definition.name, async () => await connection.delete(codes)
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(userId)))
            .execute());
    }

    /** Deletes every code that has expired, and answers how many it deleted. */
    public async deleteExpired(): Promise<number>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        return await MissingAuthTable.naming(codes.$definition.name, async () => await connection.delete(codes)
            .where(codes.expiresAt.lte(now()))
            .execute());
    }

    private async writeConnection(): Promise<DatabaseConnection["write"]>
    {
        return await this.configuredAuth.usersTable("An email verification code").writeConnection();
    }
}
