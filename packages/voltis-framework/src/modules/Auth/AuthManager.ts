import { InvalidNewUserError } from "#voltis/modules/Auth/Errors/InvalidNewUserError";
import { UserInsertSkippedError } from "#voltis/modules/Auth/Errors/UserInsertSkippedError";
import { UserNotFoundError } from "#voltis/modules/Auth/Errors/UserNotFoundError";
import { UserCreatedEvent } from "#voltis/modules/Auth/Events/UserCreatedEvent";
import { UserDeletedEvent } from "#voltis/modules/Auth/Events/UserDeletedEvent";
import { EmailTakenException } from "#voltis/modules/Auth/Exceptions/EmailTakenException";
import type { VerificationCodeStore } from "#voltis/modules/Auth/Codes/VerificationCodeStore";
import type { AuthInstallationInspector } from "#voltis/modules/Auth/Install/AuthInstallationInspector";
import type { AuthTableInstaller } from "#voltis/modules/Auth/Install/AuthTableInstaller";
import { AuthCallInput } from "#voltis/modules/Auth/Internal/AuthCallInput";
import type { AuthTransactionGate } from "#voltis/modules/Auth/Internal/AuthTransactionGate";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import { EmailAddressRule } from "#voltis/modules/Auth/Internal/EmailAddressRule";
import { NewUserInputReader } from "#voltis/modules/Auth/Internal/NewUserInputReader";
import type { AuthenticatedStreamRegistry } from "#voltis/modules/Auth/Internal/AuthenticatedStreamRegistry";
import { UserSnapshot } from "#voltis/modules/Auth/Internal/UserSnapshot";
import type { UserSessionRevoker } from "#voltis/modules/Auth/Internal/UserSessionRevoker";
import type { AuthLinkStore } from "#voltis/modules/Auth/Links/AuthLinkStore";
import type { AuthDeclaration } from "#voltis/modules/Auth/Types/AuthDeclaration";
import type { AuthInstallationStatus } from "#voltis/modules/Auth/Types/AuthInstallationStatus";
import type { AuthTableNames } from "#voltis/modules/Auth/Types/AuthTableNames";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { AuthUserId } from "#voltis/modules/Auth/Types/AuthUserId";
import type { CreateUserOptions } from "#voltis/modules/Auth/Types/CreateUserOptions";
import type { DeleteUserOptions } from "#voltis/modules/Auth/Types/DeleteUserOptions";
import type { NewUser } from "#voltis/modules/Auth/Types/NewUser";
import { Clock } from "#voltis/modules/DateTime/Clock";
import type { FrameworkEventDispatcher } from "#voltis/modules/Events/FrameworkEventDispatcher";
import type { HashManager } from "#voltis/modules/Hashing/HashManager";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import { EmailChangeReason } from "#voltis/modules/Auth/Enums/EmailChangeReason";
import { EmailChangedEvent } from "#voltis/modules/Auth/Events/EmailChangedEvent";
import type { EmailAddressChange } from "#voltis/modules/Auth/Internal/EmailAddressChange";
import type { ChangeEmailOptions } from "#voltis/modules/Auth/Types/ChangeEmailOptions";

/**
 * The user store, behind the `Auth` facade and the `auth()` helper, and
 * injectable by its type: creating, deleting and finding the users of
 * the table the app named with `configure()`, replacing a user's email
 * address, and saying whether everything signing in needs is
 * installed.
 *
 * - **Every user it hands out is a read-only copy** of the app's own
 *   row, without the password hash and the sessions-invalidated stamp.
 * - **The framework's own columns never come from input.** A new
 *   user's id, hash, verified state and sessions-invalidated stamp are
 *   set here alone.
 * - **A write may join the caller's transaction.** `createUser()` and
 *   `deleteUser()` join the one read-write transaction open on the
 *   users table's connection, so a rollback leaves no trace of them,
 *   and what follows a write, its event and a deleted user's
 *   sign-out, waits for the COMMIT. Any other transaction refuses the
 *   call, before anything is read or changed.
 * - **Nothing here holds a user.** It is one object for the process,
 *   and keeps the app's declaration and nothing about any request.
 *
 * Every method but `configure()` and `installationStatus()` throws
 * `AuthNotConfiguredError` in an app that never called `configure()`.
 */
export class AuthManager
{
    public static readonly displayName: string = "AuthManager";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly hashManager: HashManager,
        private readonly transactionGate: AuthTransactionGate,
        private readonly sessionRevoker: UserSessionRevoker,
        private readonly frameworkEvents: FrameworkEventDispatcher,
        private readonly linkStore: AuthLinkStore,
        private readonly codeStore: VerificationCodeStore,
        private readonly tableNames: AuthTableNames,
        private readonly openStreams: AuthenticatedStreamRegistry,
        private readonly emailAddressChange: EmailAddressChange,
        private readonly installationInspector: AuthInstallationInspector
    ) {}

    /**
     * Tells the framework which table is the app's users table, which
     * of its mail classes is each of auth's emails, and its rule for
     * who may sign in as another user. Called once, in the `boot()` of
     * the module that declares the table: a second call throws
     * `AuthAlreadyConfiguredError`, a table that cannot be the users
     * table throws `AuthUsersTableError`, naming the column, a mail
     * class that is not on its email's base throws
     * `AuthMailClassError`, naming the key, a rule that is not a
     * function throws `InvalidAuthOptionError`, and a call made once
     * every module has booted throws `AuthConfiguredTooLateError`.
     */
    public configure(declaration: AuthDeclaration): void
    {
        this.configuredAuth.configure(declaration);
    }

    /**
     * Refuses every later `configure()`. The kernel calls it once every
     * module has booted, before the server takes a request or a command
     * runs, so the users table never changes, or first appears, while
     * the app is running.
     */
    public closeConfiguration(): void
    {
        this.configuredAuth.close();
    }

    /**
     * Creates a user: trims the address, hashes the password and
     * inserts the row. The password may be left out, for an account
     * someone else makes for a person. `{ emailVerified: true }` marks
     * the address verified as the user is made.
     *
     * An address that already belongs to a user throws
     * `EmailTakenException`, which is answered as a failed check of the
     * `email` field. An insert something on the users table skipped,
     * with no user holding the address, throws `UserInsertSkippedError`. A column only the framework sets throws
     * `ReservedUserColumnError`, and a key that is not a column of the
     * users table throws `UnknownUserColumnError`.
     */
    public async createUser(input: NewUser, options?: CreateUserOptions): Promise<AuthUser>
    {
        const usersTable = this.configuredAuth.usersTable("Auth.createUser()");
        const newUser = NewUserInputReader.read(input, usersTable.declaration);
        const shouldMarkEmailVerified = AuthManager.readEmailVerifiedOption(options);

        // Decided before the password is hashed and before any statement,
        // so a refusal reads nothing and says nothing about the address.
        const usersTableWrite = await this.transactionGate.placeUsersTableWrite("Auth.createUser()", await usersTable.connectionName());
        const passwordHash = newUser.password === null ? null : await this.hashManager.make(newUser.password);

        const insertedRow = await usersTable.insert({
            ...newUser.ownColumnValues,
            email: newUser.emailAddress,
            passwordHash: passwordHash,
            emailVerifiedAt: shouldMarkEmailVerified ? Clock.now() : null,
        });

        // No row back is a clash on the address, the one clash the
        // insert skips. A row holding the address proves it; without one,
        // something on the table skipped the insert, and the visitor must
        // not be told their address is taken.
        if (insertedRow === null)
        {
            if (await usersTable.hasRowWithEmail(newUser.emailAddress))
            {
                throw new EmailTakenException();
            }

            throw new UserInsertSkippedError();
        }

        const frameworkEvents = this.frameworkEvents;
        const userCreated = new UserCreatedEvent(
            insertedRow["id"] as SessionUserId,
            passwordHash !== null,
            insertedRow["emailVerifiedAt"] !== null
        );

        await usersTableWrite.runOnceWriteStands(async function(): Promise<void>
        {
            await frameworkEvents.dispatch(userCreated);
        });

        return UserSnapshot.of(insertedRow);
    }

    /**
     * Deletes a user, and answers whether there was a user to delete.
     * The row is retired and kept when the users table has soft
     * deletes, and deleted otherwise. `{ hardDelete: true }` deletes
     * the row whatever the table declares, a retired user's row
     * included, so a user retired earlier can be removed for good.
     *
     * The user's reset links, magic links and verification codes are
     * deleted with the row, and once the delete stands, every session
     * of the user is revoked. Rows of the app's own that refer to the
     * user are the app's to remove first: one that still refers to
     * them, through a foreign key with no action, makes the database
     * refuse a delete, and nothing is then deleted.
     */
    public async deleteUser(userId: AuthUserId, options?: DeleteUserOptions): Promise<boolean>
    {
        const call = "Auth.deleteUser()";
        const usersTable = this.configuredAuth.usersTable(call);
        const hardDelete = AuthCallInput.readBooleanOption(call, options, "hardDelete", false);
        const usersTableWrite = await this.transactionGate.placeUsersTableWrite(call, await usersTable.connectionName());

        // An id the key column could never hold names no user, and is
        // never sent: the statement would fail, and a transaction with it.
        if (usersTable.isReadableId(userId) === false)
        {
            return false;
        }

        // The row first and what refers to it after, as one write: the
        // caller's transaction when the write joined one, and a
        // transaction of its own otherwise.
        const removeUserWithLinksAndCodes = async (): Promise<SessionUserId | null> =>
        {
            const removedRowId = await usersTable.remove(userId, { hardDelete: hardDelete });

            if (removedRowId !== null)
            {
                await this.linkStore.deleteEveryLinkOf(removedRowId);
                await this.codeStore.deleteEveryCodeOf(removedRowId);
            }

            return removedRowId;
        };

        const removedUserId = usersTableWrite.joinsOpenTransaction
            ? await removeUserWithLinksAndCodes()
            : await usersTable.transaction(removeUserWithLinksAndCodes);

        if (removedUserId === null)
        {
            return false;
        }

        const wasRetired = usersTable.retiresRows && hardDelete === false;

        await usersTableWrite.runOnceWriteStands(async () => await this.signOutAndReportDeleted(removedUserId, wasRetired));

        return true;
    }

    /**
     * Replaces a user's email address at once, with no code and no
     * check of a password: for the app's own code, such as an admin
     * page or a command. It answers the user as they now are.
     *
     * Its defaults are the safe ones, and each has an option that turns
     * it off. The new address is unverified, since nobody has proved
     * they own it, unless `{ emailVerified: true }` is given. The user
     * is signed out everywhere, unless `{ invalidateSessions: false }`
     * is given. A notice is sent to the address the account had, when
     * that address had been verified, unless
     * `{ notifyPreviousAddress: false }` is given. The user's reset
     * links, magic links and verification codes are deleted either
     * way, a change of address they had waiting among them.
     *
     * A user who does not exist throws `UserNotFoundError`. The
     * account's own address throws `EmailUnchangedException`, and an
     * address another account has throws `EmailTakenException`. It is
     * refused inside a database transaction.
     */
    public async changeEmail(userId: AuthUserId, emailAddress: string, options?: ChangeEmailOptions): Promise<AuthUser>
    {
        const call = "Auth.changeEmail()";

        this.configuredAuth.usersTable(call);

        await this.transactionGate.requireOutsideTransaction(call);

        const marksEmailVerified = AuthCallInput.readBooleanOption(call, options, "emailVerified", false);
        const endsSessions = AuthCallInput.readBooleanOption(call, options, "invalidateSessions", true);
        const shouldNotifyPreviousAddress = AuthCallInput.readBooleanOption(call, options, "notifyPreviousAddress", true);
        const newEmailAddress = AuthCallInput.readNewEmailAddress(call, emailAddress);

        if (shouldNotifyPreviousAddress)
        {
            await this.emailAddressChange.requireNoticeSendable(call);
        }

        const { change, user } = await this.emailAddressChange.replace(userId, newEmailAddress, {
            marksEmailVerified: marksEmailVerified,
            endsSessions: endsSessions,
        });

        // An address nobody proved is never sent the notice.
        const notifiesPreviousAddress = shouldNotifyPreviousAddress && change.previousEmailWasVerified;

        try
        {
            await this.sessionRevoker.revokeThenDispatch({
                userId: change.userId,
                revocation: endsSessions
                    ? {
                        kind: "revoke",
                        revokeSessions: async () => await this.sessionRevoker.revokeEverySessionOf(change.userId),
                        failureMessage: "A user's email address was changed, and their sessions could not be revoked. " +
                            "Each stops working at its next request, when its sessions-invalidated stamp is found not " +
                            "to be the user's, and an open stream of theirs is ended at the next recheck of open " +
                            "streams. With auth.streams.recheckInterval set to null there is no recheck, and such a " +
                            "stream stays open until its client disconnects.",
                    }
                    : { kind: "none" },
                events: [
                    new EmailChangedEvent(change.userId, change.previousEmail, change.newEmail, EmailChangeReason.Set, notifiesPreviousAddress),
                ],
            });
        }
        finally
        {
            if (notifiesPreviousAddress)
            {
                await this.emailAddressChange.sendNoticeOf(change);
            }
        }

        return user;
    }

    /** The user with this id, or `null` when there is none. A retired user is not found. */
    public async findUser(userId: AuthUserId): Promise<AuthUser | null>
    {
        return await this.findUserFor(userId, "Auth.findUser()");
    }

    /** The user with this id, or `UserNotFoundError`, which the HTTP layer answers with a `404`. */
    public async findUserOrFail(userId: AuthUserId): Promise<AuthUser>
    {
        const user = await this.findUserFor(userId, "Auth.findUserOrFail()");

        if (user === null)
        {
            throw new UserNotFoundError(await this.configuredAuth.usersTable("Auth.findUserOrFail()").findByIdStatementText());
        }

        return user;
    }

    /**
     * The user with this id, or `null`, read for the call named
     * `calledAs`, which is the call an app that never configured auth is
     * told was refused.
     */
    private async findUserFor(userId: AuthUserId, calledAs: string): Promise<AuthUser | null>
    {
        const usersTable = this.configuredAuth.usersTable(calledAs);

        // An id the key column could never hold names no user, and is
        // never sent: the statement would fail, and a transaction with it.
        if (usersTable.isReadableId(userId) === false)
        {
            return null;
        }

        const storedRow = await usersTable.findById(userId);

        return storedRow === null ? null : UserSnapshot.of(storedRow);
    }

    /**
     * The user with this address, compared without regard to letter
     * case, or `null` when there is none. Text that is not an address a
     * user can have names no user, and runs no query.
     */
    public async findUserByEmail(emailAddress: string): Promise<AuthUser | null>
    {
        const usersTable = this.configuredAuth.usersTable("Auth.findUserByEmail()");
        const normalisedAddress = EmailAddressRule.normalise(emailAddress);

        if (normalisedAddress === null)
        {
            return null;
        }

        const storedRow = await usersTable.findByEmail(normalisedAddress);

        return storedRow === null ? null : UserSnapshot.of(storedRow);
    }

    /**
     * Whether everything signing in needs is in place: a database, the
     * session table, the users table with every column its declaration
     * has, the three tables of links and codes, and a default mail
     * sender when the app sends auth emails. It answers
     * `{ installed: true }`, or `{ installed: false, missing }`, where
     * each entry of `missing` names one thing, says so in a sentence,
     * and gives the console command that puts it right when there is
     * one.
     *
     * It is for a page that shows an app's developer what is left to
     * set up, and it never throws for a database that is missing or
     * cannot be reached: each is an entry. Its sentences name tables
     * and columns, so a page shows them outside production only. A yes
     * is remembered until the app restarts, unless it was read inside a
     * transaction, whose rollback could remove the tables it read. A no
     * is read again at each call.
     *
     * It stands in for migrations, which the framework does not have
     * yet: with them, whether an app is installed becomes whether its
     * migrations have run.
     */
    public async installationStatus(): Promise<AuthInstallationStatus>
    {
        return await this.installationInspector.inspect();
    }

    /**
     * What `auth:install-tables` creates auth's tables with, and checks
     * them against: the users table, and the three tables of links and
     * codes.
     */
    public async tableInstaller(): Promise<AuthTableInstaller>
    {
        return await this.configuredAuth.usersTable("auth:install-tables").tableInstaller(this.tableNames);
    }

    /**
     * What follows a delete that stands: every open stream that acts
     * as the user is ended, their own and one opened by a user signed
     * in as them, then the user's sessions are revoked, then the event
     * is dispatched, whether or not the revocation succeeded, since
     * the user is gone either way.
     */
    private async signOutAndReportDeleted(userId: SessionUserId, wasRetired: boolean): Promise<void>
    {
        this.openStreams.endStreamsActingAs(userId);

        await this.sessionRevoker.revokeThenDispatch({
            userId: userId,
            revocation: {
                kind: "revoke",
                revokeSessions: async () => await this.sessionRevoker.revokeEverySessionOf(userId),
                failureMessage: "A deleted user's sessions could not be revoked. Each stops working at its next request, " +
                    "when no row is found for its user. Their open streams in this server process were ended as the " +
                    "delete stood, and one in another process is ended at its next recheck of open streams. With " +
                    "auth.streams.recheckInterval set to null there is no recheck, and such a stream stays open until " +
                    "its client disconnects.",
            },
            events: [new UserDeletedEvent(userId, wasRetired)],
        });
    }

    private static readEmailVerifiedOption(options: CreateUserOptions | undefined): boolean
    {
        const emailVerified: unknown = options?.emailVerified;

        if (emailVerified !== undefined && typeof emailVerified !== "boolean")
        {
            throw new InvalidNewUserError("input", "the `emailVerified` option must be true or false when it is given.");
        }

        return emailVerified === true;
    }
}
