import { VerificationCodeFormat } from "#voltis/modules/Auth/Codes/VerificationCodeFormat";
import { VerificationCodesTable } from "#voltis/modules/Auth/Codes/VerificationCodesTable";
import type { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { PendingEmailChangeCodeState } from "#voltis/modules/Auth/Enums/PendingEmailChangeCodeState";
import { VerificationCodeState } from "#voltis/modules/Auth/Enums/VerificationCodeState";
import { VerificationCodePurpose } from "#voltis/modules/Auth/Enums/VerificationCodePurpose";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import { MissingAuthTable } from "#voltis/modules/Auth/Internal/MissingAuthTable";
import { UserIdReferenceColumn } from "#voltis/modules/Auth/Schema/UserIdReferenceColumn";
import type { CodeCheckOutcome } from "#voltis/modules/Auth/Types/CodeCheckOutcome";
import type { DeclaredVerificationCodesTable } from "#voltis/modules/Auth/Types/DeclaredVerificationCodesTable";
import type { IssuedAddressChangeCode } from "#voltis/modules/Auth/Types/IssuedAddressChangeCode";
import type { IssuedCode } from "#voltis/modules/Auth/Types/IssuedCode";
import type { LockedUserRow } from "#voltis/modules/Auth/Types/LockedUserRow";
import type { NewAddressCodeCheckOutcome } from "#voltis/modules/Auth/Types/NewAddressCodeCheckOutcome";
import type { NewVerificationCode } from "#voltis/modules/Auth/Types/NewVerificationCode";
import type { PendingAddressChangeSaveOutcome } from "#voltis/modules/Auth/Types/PendingAddressChangeSaveOutcome";
import type { VerificationCodeStatus } from "#voltis/modules/Auth/Types/VerificationCodeStatus";
import type { WaitingAddressChange } from "#voltis/modules/Auth/Types/WaitingAddressChange";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import { Duration } from "#voltis/modules/DateTime/Duration";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { HashManager } from "#voltis/modules/Hashing/HashManager";
import { Hasher } from "#voltis/modules/Hashing/Hasher";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/** The ages past which the prune deletes a row, each a setting of the app's. */
type VerificationCodePruneAges = {
    /** How long a verification code works: `auth.verification.codeExpiry`. */
    readonly verificationCodeExpiryMs: number;

    /** How long a change of address waits to be confirmed: `auth.emailChange.pendingExpiry`. */
    readonly pendingExpiryMs: number;

    /** The wait before a user is sent another code: `auth.verification.resendAfter`. */
    readonly resendAfterMs: number;
};

/**
 * The one class that reads and writes the table of email verification
 * codes.
 *
 * - **Only a code's hash is stored, made as a password's hash is.** A
 *   code is eight characters, short enough that a plain digest of it
 *   could be worked back to the code from a copy of the table. The
 *   password hasher makes each guess costly, as it does for a password.
 * - **A user is not sent a new code within
 *   `auth.verification.resendAfter` of the last one.** This wait is read from the table: a row counts
 *   towards it while it is younger than that setting, whether or not
 *   its code still works. For a change of address, the rows of waiting
 *   changes and of cancelled changes count together.
 * - **A code works once,** and stops working after its last wrong try.
 *   A miss raises the code's count of wrong tries in one statement. A
 *   code that has had its last try keeps its row, which every check
 *   passes over, so the user still waits the full time before another
 *   code is sent.
 * - **A row for a change of address is the change that waits to be
 *   confirmed, and outlives its code.** It is written when the change
 *   is asked for, with the new address and no code. Whatever sends the
 *   email gives it its code. It is kept, with a code that works or one
 *   that no longer does, until the change is confirmed, cancelled or
 *   replaced, until the user's codes are deleted with a new password
 *   set for them or an address set for them, or until it is
 *   `auth.emailChange.pendingExpiry` old. Every read applies that age,
 *   whether or not the prune has run.
 * - **A row is never rewritten to stand for a newer request.** A new
 *   code for a waiting change is a new row for the same address, in
 *   place of the old one, so a row's creation time is always when its
 *   code was asked for.
 * - **A row whose email could not be sent is kept, with no code and
 *   the time the send failed,** so that a page can say what happened:
 *   a change of address, and a code for the account's own address
 *   alike. It does not count towards the wait for the next code,
 *   since nothing was mailed, and the next code takes its place.
 * - **A cancelled change keeps its row, with no address and no code,**
 *   so nothing can be confirmed with it, but it still counts towards
 *   the wait for the next code. Cancelling a change and asking for
 *   another does not get a code sent any sooner.
 * - **Every time is the database's own:** a code's expiry is computed
 *   in the statement that inserts it, and both the wait for the next
 *   code and a code's expiry are judged against the database's clock.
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

    /** The purposes whose rows count towards the wait for the next code for a change of address. */
    private static readonly ADDRESS_CHANGE_PURPOSES: readonly VerificationCodePurpose[] = [
        VerificationCodePurpose.ProveNewAddress,
        VerificationCodePurpose.CancelledAddressChange,
    ];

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
     * `resendAfterMs` ago, a code that has had its last wrong try
     * included.
     */
    public async wasIssuedWithin(userId: SessionUserId, purpose: VerificationCodePurpose, resendAfterMs: number): Promise<boolean>
    {
        return await this.hasRowMadeWithin(userId, [purpose], resendAfterMs);
    }

    /**
     * Whether a code for a change of address was asked for by the user
     * less than `resendAfterMs` ago: for a change that still waits,
     * whether its code works, has expired or has used up its tries, or
     * for one they have since cancelled. A change whose email could not
     * be sent is not counted, since no code was mailed for it.
     */
    public async wasAddressChangeCodeAskedForWithin(userId: SessionUserId, resendAfterMs: number): Promise<boolean>
    {
        return await this.hasRowMadeWithin(userId, VerificationCodeStore.ADDRESS_CHANGE_PURPOSES, resendAfterMs);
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

        // The insert above wrote the expiry, so the row it answers holds
        // one: the column allows none only for a row with no code.
        return { outcome: "issued", codeId: insertedCode.id, expiresAt: insertedCode.expiresAt as Instant };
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
            .where(codes.codeHash.isNotNull())
            .where(codes.expiresAt.gt(now()))
            .where(codes.failedAttempts.lt(maxAttempts))
            .orderBy(codes.createdAt.desc())
            .limit(1)
            .first());

        if (usableCode === null || usableCode.codeHash === null)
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

        // The row is kept: it has no tries left, so no check finds it,
        // but it still counts towards the wait for the next code.
        if (missedCode === null || missedCode.failedAttempts >= maxAttempts)
        {
            return { outcome: "exhausted" };
        }

        return { outcome: "mismatched" };
    }

    /**
     * How the user's newest code for the address their account has
     * stands, or `null` when they have none: no code was made for
     * that address, or its row has been pruned. A row whose email
     * could not be sent holds no code, and is read as `send-failed`.
     */
    public async findVerificationCodeFor(
        userId: SessionUserId,
        emailAddress: string,
        maxAttempts: number
    ): Promise<VerificationCodeStatus | null>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        const newestRow = await MissingAuthTable.naming(codes.$definition.name, async () => await connection.from(codes)
            .select(
                codes.createdAt,
                codes.expiresAt,
                codes.sendFailedAt,
                sql<boolean>`${codes.expiresAt} is not null and ${codes.expiresAt} > now() and ${codes.failedAttempts} < ${maxAttempts}`.as("isCodeUsable")
            )
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(userId)))
            .where(codes.purpose.eq(VerificationCodePurpose.VerifyCurrentAddress))
            .where(codes.email.eq(emailAddress))
            .orderBy(codes.createdAt.desc())
            .limit(1)
            .first());

        if (newestRow === null)
        {
            return null;
        }

        if (newestRow.sendFailedAt !== null)
        {
            return { codeState: VerificationCodeState.SendFailed, codeIssuedAt: newestRow.createdAt, codeExpiresAt: null };
        }

        return {
            codeState: newestRow.isCodeUsable ? VerificationCodeState.Usable : VerificationCodeState.NoLongerUsable,
            codeIssuedAt: newestRow.createdAt,
            codeExpiresAt: newestRow.expiresAt,
        };
    }

    /**
     * Saves the change of address a locked user asked for, waiting for
     * its code: a row that holds the new address and no code yet. It
     * takes the place of a change that was waiting and of the row a
     * cancelled change left. Nothing is saved when a code for a change
     * of address was asked for less than `resendAfterMs` ago.
     */
    public async savePendingAddressChange(
        lockedUser: LockedUserRow,
        newEmailAddress: string,
        resendAfterMs: number
    ): Promise<PendingAddressChangeSaveOutcome>
    {
        if (await this.wasAddressChangeCodeAskedForWithin(lockedUser.id, resendAfterMs))
        {
            return "too-soon";
        }

        await this.writeChangeAwaitingItsCode(lockedUser, newEmailAddress);

        return "saved";
    }

    /**
     * The change of address that waits for the user, or `null` when
     * none does. One asked for more than `pendingExpiryMs` ago is read
     * as none, whether or not the prune has removed its row.
     */
    public async findWaitingAddressChange(
        userId: SessionUserId,
        pendingExpiryMs: number,
        maxAttempts: number
    ): Promise<WaitingAddressChange | null>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        const waitingRow = await MissingAuthTable.naming(codes.$definition.name, async () => await connection.from(codes)
            .select(
                codes.id,
                codes.email,
                codes.createdAt,
                codes.expiresAt,
                codes.sendFailedAt,
                sql<boolean>`${codes.expiresAt} is not null and ${codes.expiresAt} > now() and ${codes.failedAttempts} < ${maxAttempts}`.as("isCodeUsable")
            )
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(userId)))
            .where(codes.purpose.eq(VerificationCodePurpose.ProveNewAddress))
            .where(codes.email.isNotNull())
            .where(codes.createdAt.gt(now().minus(Duration.ofMilliseconds(pendingExpiryMs))))
            .orderBy(codes.createdAt.desc())
            .limit(1)
            .first());

        if (waitingRow === null || waitingRow.email === null)
        {
            return null;
        }

        // A row with no expiry has no code: its email could not be sent,
        // or whatever sends it has not made the code yet.
        if (waitingRow.expiresAt === null)
        {
            return {
                id: waitingRow.id,
                emailAddress: waitingRow.email,
                codeAskedForAt: waitingRow.createdAt,
                codeState: waitingRow.sendFailedAt === null ? PendingEmailChangeCodeState.BeingSent : PendingEmailChangeCodeState.SendFailed,
                codeExpiresAt: null,
            };
        }

        return {
            id: waitingRow.id,
            emailAddress: waitingRow.email,
            codeAskedForAt: waitingRow.createdAt,
            codeState: waitingRow.isCodeUsable ? PendingEmailChangeCodeState.Usable : PendingEmailChangeCodeState.NoLongerUsable,
            codeExpiresAt: waitingRow.expiresAt,
        };
    }

    /**
     * Puts a new row in the place of a locked user's waiting change,
     * for the same address and with no code, so that it waits for a new
     * one. The wait for the next code and the change's own life are
     * both counted from the new row's creation.
     */
    public async renewAddressChange(lockedUser: LockedUserRow, waitingChange: WaitingAddressChange): Promise<void>
    {
        await this.writeChangeAwaitingItsCode(lockedUser, waitingChange.emailAddress);
    }

    /**
     * Issues the code of a locked user's pending change of address,
     * which lasts `lifetimeMs`, and answers the address it is to be
     * mailed to. Nothing is stored when no change of theirs waits for a
     * code: none waits at all, its code has been made already, or an
     * earlier send of its code failed.
     */
    public async issueAddressChangeCode(
        lockedUser: LockedUserRow,
        newCode: NewVerificationCode,
        lifetimeMs: number,
        pendingExpiryMs: number
    ): Promise<IssuedAddressChangeCode>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        const filledRow = await MissingAuthTable.naming(codes.$definition.name, async () => await connection.update(codes)
            .set({
                codeHash: newCode.codeHash,
                expiresAt: now().plus(Duration.ofMilliseconds(lifetimeMs)),
            })
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(lockedUser.id)))
            .where(codes.purpose.eq(VerificationCodePurpose.ProveNewAddress))
            .where(codes.email.isNotNull())
            .where(codes.codeHash.isNull())
            .where(codes.sendFailedAt.isNull())
            .where(codes.createdAt.gt(now().minus(Duration.ofMilliseconds(pendingExpiryMs))))
            .returning(codes.id, codes.email, codes.expiresAt)
            .first());

        if (filledRow === null)
        {
            return { outcome: "no-change-waiting" };
        }

        // The statement above matched only a row that holds an address,
        // and wrote its expiry, so the row it answers holds both.
        return {
            outcome: "issued",
            codeId: filledRow.id,
            emailAddress: filledRow.email as string,
            expiresAt: filledRow.expiresAt as Instant,
        };
    }

    /**
     * Records that the email carrying a code could not be sent: the
     * code's row is kept, with no code and the time of the failure, so
     * that a page can say so and the person can have a code sent again.
     * A waiting change of address stays waiting. Such a row does not
     * count towards the wait for the next code.
     */
    public async recordFailedSendOf(codeId: string): Promise<void>
    {
        const codes = this.codes;

        await (await this.writeConnection()).update(codes)
            .set({ codeHash: null, expiresAt: null, sendFailedAt: now() })
            .where(codes.id.eq(codeId))
            .execute();
    }

    /**
     * Checks what a locked user typed against the code of their
     * waiting change of address, while it still works: it has been
     * made, has not expired and has tries left. `typedCode` is a code's
     * eight characters, as `VerificationCodeFormat` read them. A match
     * leaves the row in place and answers its id and address.
     */
    public async checkTypedCodeForNewAddress(
        lockedUser: LockedUserRow,
        typedCode: string,
        maxAttempts: number,
        pendingExpiryMs: number
    ): Promise<NewAddressCodeCheckOutcome>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        const usableCode = await MissingAuthTable.naming(codes.$definition.name, async () => await connection.from(codes)
            .select(codes.id, codes.email, codes.codeHash)
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(lockedUser.id)))
            .where(codes.purpose.eq(VerificationCodePurpose.ProveNewAddress))
            .where(codes.email.isNotNull())
            .where(codes.codeHash.isNotNull())
            .where(codes.expiresAt.gt(now()))
            .where(codes.failedAttempts.lt(maxAttempts))
            .where(codes.createdAt.gt(now().minus(Duration.ofMilliseconds(pendingExpiryMs))))
            .orderBy(codes.createdAt.desc())
            .limit(1)
            .first());

        if (usableCode === null || usableCode.codeHash === null || usableCode.email === null)
        {
            return { outcome: "no-usable-code" };
        }

        if (await this.hashManager.verify(typedCode, usableCode.codeHash))
        {
            return { outcome: "matched", codeId: usableCode.id, emailAddress: usableCode.email };
        }

        const missedCode = await connection.update(codes)
            .set({ failedAttempts: sql<number>`${codes.failedAttempts} + 1` })
            .where(codes.id.eq(usableCode.id))
            .returning(codes.failedAttempts)
            .first();

        // The row is kept: the change still waits, with a code that no
        // longer works, until the person has a new one sent or cancels.
        return missedCode === null || missedCode.failedAttempts >= maxAttempts
            ? { outcome: "exhausted" }
            : { outcome: "mismatched" };
    }

    /**
     * Cancels the user's waiting change of address, and does nothing
     * when none waits. Its row is kept with no address and no code, so
     * that it still counts towards the wait for the next code.
     */
    public async cancelAddressChangeOf(userId: SessionUserId): Promise<void>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        await MissingAuthTable.naming(codes.$definition.name, async () => await connection.update(codes)
            .set({
                purpose: VerificationCodePurpose.CancelledAddressChange,
                email: null,
                codeHash: null,
                expiresAt: null,
            })
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(userId)))
            .where(codes.purpose.eq(VerificationCodePurpose.ProveNewAddress))
            .execute());
    }

    /**
     * Deletes the user's waiting change of address, for a change to
     * the account that must leave none waiting, such as a password set
     * through a reset link.
     */
    public async deleteAddressChangeOf(userId: SessionUserId): Promise<void>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        await MissingAuthTable.naming(codes.$definition.name, async () => await connection.delete(codes)
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(userId)))
            .where(codes.purpose.eq(VerificationCodePurpose.ProveNewAddress))
            .execute());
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

    /**
     * Deletes every row that nothing reads any longer, and answers how
     * many it deleted:
     *
     * - a code for an account's own address once it has expired;
     * - the row of such a code whose email could not be sent, which
     *   has no expiry, once `verificationCodeExpiryMs` has passed since
     *   the send was tried;
     * - a change of address once it has waited `pendingExpiryMs`;
     * - the row a cancelled change left once `resendAfterMs` has passed
     *   since its code was asked for.
     */
    public async deleteExpired(ages: VerificationCodePruneAges): Promise<number>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        return await MissingAuthTable.naming(codes.$definition.name, async function(): Promise<number>
        {
            const expiredCodeCount = await connection.delete(codes)
                .where(codes.purpose.eq(VerificationCodePurpose.VerifyCurrentAddress))
                .where(codes.expiresAt.lte(now()))
                .execute();

            const unsentCodeCount = await connection.delete(codes)
                .where(codes.purpose.eq(VerificationCodePurpose.VerifyCurrentAddress))
                .where(codes.sendFailedAt.isNotNull())
                .where(codes.createdAt.lte(now().minus(Duration.ofMilliseconds(ages.verificationCodeExpiryMs))))
                .execute();

            const expiredAddressChangeCount = await connection.delete(codes)
                .where(codes.purpose.eq(VerificationCodePurpose.ProveNewAddress))
                .where(codes.createdAt.lte(now().minus(Duration.ofMilliseconds(ages.pendingExpiryMs))))
                .execute();

            const cancelledAddressChangeCount = await connection.delete(codes)
                .where(codes.purpose.eq(VerificationCodePurpose.CancelledAddressChange))
                .where(codes.createdAt.lte(now().minus(Duration.ofMilliseconds(ages.resendAfterMs))))
                .execute();

            return expiredCodeCount + unsentCodeCount + expiredAddressChangeCount + cancelledAddressChangeCount;
        });
    }

    private async hasRowMadeWithin(
        userId: SessionUserId,
        purposes: readonly VerificationCodePurpose[],
        withinMs: number
    ): Promise<boolean>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        return await MissingAuthTable.naming(codes.$definition.name, async () => await connection.from(codes)
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(userId)))
            .where(codes.purpose.in(purposes))
            .where(codes.sendFailedAt.isNull())
            .where(codes.createdAt.gt(now().minus(Duration.ofMilliseconds(withinMs))))
            .exists());
    }

    /**
     * Writes a change of address that waits for its code, in place of
     * whatever a locked user's earlier change left: a waiting change, a
     * change whose email could not be sent, or the row a cancelled
     * change left. The new row holds the address and no code.
     */
    private async writeChangeAwaitingItsCode(lockedUser: LockedUserRow, newEmailAddress: string): Promise<void>
    {
        const codes = this.codes;
        const connection = await this.writeConnection();

        await connection.delete(codes)
            .where(codes.userId.eq(UserIdReferenceColumn.cellOf(lockedUser.id)))
            .where(codes.purpose.in(VerificationCodeStore.ADDRESS_CHANGE_PURPOSES))
            .execute();

        await connection.insert(codes)
            .values({
                id: Hasher.randomUuid(),
                userId: UserIdReferenceColumn.cellOf(lockedUser.id),
                purpose: VerificationCodePurpose.ProveNewAddress,
                email: newEmailAddress,
            })
            .execute();
    }

    private async writeConnection(): Promise<DatabaseConnection["write"]>
    {
        return await this.configuredAuth.usersTable("An email verification code").writeConnection();
    }
}
