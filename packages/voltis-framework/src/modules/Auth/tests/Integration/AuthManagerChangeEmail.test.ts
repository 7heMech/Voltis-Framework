import { beforeAll, describe, expect, test } from "bun:test";
import { Auth } from "#voltis/modules/Auth/Auth";
import { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { AuthMailNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { InvalidAuthOptionError } from "#voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { UnusableEmailAddressError } from "#voltis/modules/Auth/Errors/UnusableEmailAddressError";
import { UserNotFoundError } from "#voltis/modules/Auth/Errors/UserNotFoundError";
import { EmailChangedEvent } from "#voltis/modules/Auth/Events/EmailChangedEvent";
import { EmailTakenException } from "#voltis/modules/Auth/Exceptions/EmailTakenException";
import { EmailUnchangedException } from "#voltis/modules/Auth/Exceptions/EmailUnchangedException";
import type { AuthMailClasses } from "#voltis/modules/Auth/Types/AuthMailClasses";
import type { AuthUserId } from "#voltis/modules/Auth/Types/AuthUserId";
import type { ChangeEmailOptions } from "#voltis/modules/Auth/Types/ChangeEmailOptions";
import { PropsListingEmailChangeNoticeMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/EmailChangeCases/Application/Mail/PropsListingEmailChangeNoticeMail";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthMailReading } from "#voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthStatementAnswers } from "#voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "#voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { HeldUserRowValues } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { CountingHashManager } from "#voltis/modules/Testing/Internal/Hashing/CountingHashManager";
import { recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The change of a user's email address the app's own code makes, with
 * `Auth.changeEmail()`: an admin page or a support command replacing an
 * address at once, with no code typed in. It is a change no one proved,
 * so by default it leaves the new address unverified, signs the user
 * out everywhere and tells the address the account had; each option
 * turns off one of those, and nothing else.
 *
 * The call is made through the facade, outside any request, with the
 * real Auth, Session and Mail modules over the fake database. A case
 * pins the statement that writes the change, the sessions the store
 * still holds, the event and the notice, and every refusal by its
 * class, decided before anything is written. Where a case needs what
 * Postgres answers to the write, it scripts that answer.
 */

const PASSWORD = "correct horse battery staple";

const ADA_ID = 1;
const ADA_EMAIL = "ada@example.test";
const NEW_EMAIL = "ada.new@example.test";

const BOB_ID = 2;
const BOB_EMAIL = "bob@example.test";

/** The stamp the scripted write of an address hands back when it replaces the user's, as `gen_random_uuid()::text` would. */
const NEW_STAMP = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

const CODES_TABLE = "email_verification_codes";
const RESET_LINKS_TABLE = "reset_tokens";
const MAGIC_LINKS_TABLE = "magic_login_links";

/** The alias the read of a user by id gives the `email` column, its second entry. */
const READ_EMAIL_ALIAS = "c1";

/** Text that only the statement it names holds. */
const StatementFragment = {
    readsUserById: "\"users\".\"first_name\" as \"c4\"",
    locksUserRow: "for update",
} as const;

/** The mail classes the wiring configures: the fixture's own, with the notice listing its props. */
const MAIL_CLASSES: AuthMailClasses = {
    ...AuthTestWiring.FIXTURE_MAIL_CLASSES,
    emailChangeNotice: PropsListingEmailChangeNoticeMail,
};

/** The hash of `PASSWORD` the users are held with, made once at the fixture's settings. */
const fixtureHashes = { password: "" };

beforeAll(async () =>
{
    fixtureHashes.password = await CountingHashManager.create().make(PASSWORD);
});

AuthTestWiring.installIsolation();

function whoAmI(context: RouteContext): HttpResponse
{
    return context.response.json({ isAuthenticated: context.auth.isAuthenticated });
}

/**
 * The wiring with Ada, verified, and Bob in the users table, and a
 * client signed in as Ada, whose session the store holds.
 */
async function adaSignedIn(
    options: { readonly ada?: HeldUserRowValues; readonly wiringOptions?: AuthTestWiringOptions } = {}
): Promise<{ readonly wiring: AuthTestWiring; readonly client: SignedInClient }>
{
    const wiring = await AuthTestWiring.create({ mailClasses: MAIL_CLASSES, ...options.wiringOptions });

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ passwordHash: fixtureHashes.password, ...options.ada }),
        TestUsersTable.heldRow({ id: BOB_ID, email: BOB_EMAIL, passwordHash: fixtureHashes.password, firstName: "Bob" }),
    ]);
    wiring.signInRoute();
    wiring.webRoute("GET", "/whoami", whoAmI);

    return { wiring: wiring, client: await wiring.signedInClient(ADA_EMAIL, PASSWORD) };
}

async function isSignedIn(client: SignedInClient): Promise<boolean>
{
    return (await (await client.send("GET", "/whoami")).response.json() as { isAuthenticated: boolean }).isAuthenticated;
}

/** The names of the props the framework handed a mail class that lists them. */
function propsHandedTo(mailText: string | null): readonly string[]
{
    const propsLine = (mailText ?? "").split("\n").map((line) => line.trim()).find((line) => line.startsWith("PROPS:"));

    return propsLine === undefined ? [] : propsLine.slice("PROPS:".length).split(",");
}

describe("Auth.changeEmail() — the address replaced at once", () =>
{
    test("the address is replaced at once with the trimmed address, unverified, in one statement that also replaces the sessions-invalidated stamp", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);

        const { statements } = await wiring.database.statementsSentDuring(async () => await Auth.changeEmail(ADA_ID, "  ada.new@example.test\t"));
        const addressWrite = FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE);

        expect(FakeOrmDatabase.writeTextsAmong(statements).filter((statementText) => statementText.startsWith("update \"users\""))).toEqual([addressWrite.text]);
        expect(addressWrite.text).toBe(
            "update \"users\" set \"email\" = $1, \"email_verified_at\" = $2, \"sessions_invalidated_stamp\" = gen_random_uuid()::text, " +
            "\"updated_at\" = $3 where \"users\".\"id\" = $4 returning \"users\".\"sessions_invalidated_stamp\" as \"c0\""
        );
        expect(addressWrite.parameters).toEqual([NEW_EMAIL, null, AuthTestWiring.FROZEN_AT, ADA_ID]);
    });

    test("the user is answered as their row is once the change stands, read after its COMMIT, without the password hash or the stamp", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        // Postgres's read of the row after the COMMIT finds the new
        // address, which the fake, changing nothing an UPDATE sends,
        // does not hold.
        wiring.database.whileAnsweringNextStatementContaining(AuthStatementAnswers.ADDRESS_WRITE, () =>
        {
            wiring.database.reshapeAnswerToNextStatementContaining(StatementFragment.readsUserById, (answer) => ({
                ...answer,
                rows: answer.rows.map((row) => ({ ...row, [READ_EMAIL_ALIAS]: NEW_EMAIL })),
            }));
        });

        const user = await Auth.changeEmail(ADA_ID, NEW_EMAIL);

        expect(TestUsersTable.rowOf(user).email).toBe(NEW_EMAIL);
        expect(Object.keys(user)).not.toContain("passwordHash");
        expect(Object.keys(user)).not.toContain("sessionsInvalidatedStamp");
    });

    test("by default the user's sessions are revoked by the change itself, every row deleted before any makes another request, and the user is signed out", async () =>
    {
        const { wiring, client } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        await Auth.changeEmail(ADA_ID, NEW_EMAIL);

        // Counted before the session makes a request: the loader would
        // end it by its stamp whether or not the change revoked it.
        expect(wiring.storedSessionCountOf(ADA_ID)).toBe(0);
        expect(await isSignedIn(client)).toBe(false);
    });

    test("by default a notice goes to the address the account had, which had been verified, handed the new address and the time of the change and nothing else", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        await Auth.changeEmail(ADA_ID, NEW_EMAIL);

        const notice = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA_EMAIL);

        expect([notice.kind, notice.newEmail]).toEqual(["email-change-notice", NEW_EMAIL]);
        expect(propsHandedTo(wiring.mailDriver.sentMails[0]?.text ?? null)).toEqual(["changedAt", "newEmail"]);
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test("EmailChangedEvent is dispatched once, outside any transaction, with the user's id, both addresses, `set`, and that a notice goes to the old address", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        await Auth.changeEmail(ADA_ID, NEW_EMAIL);

        const changed = wiring.events.onlyEventOf(EmailChangedEvent);
        const delivery = wiring.events.recorder.deliveries().find((recorded) => recorded.event === changed);

        expect([changed.userId, changed.previousEmail, changed.newEmail, changed.reason, changed.notifiesPreviousAddress])
            .toEqual([ADA_ID, ADA_EMAIL, NEW_EMAIL, "set", true]);
        expect(delivery?.insideOpenTransaction).toBe(false);
    });

    test("after the change stands, the sessions are revoked first, then the event is dispatched, then the notice is handed over", async () =>
    {
        const observedAtTheEvent: { readonly sessions: number; readonly mails: number }[] = [];
        const caseWiring: { current: AuthTestWiring | null } = { current: null };
        const { wiring } = await adaSignedIn({
            wiringOptions: {
                mailClasses: MAIL_CLASSES,
                registerListeners: (events) =>
                {
                    events.listen(EmailChangedEvent, () =>
                    {
                        if (caseWiring.current !== null)
                        {
                            observedAtTheEvent.push({
                                sessions: caseWiring.current.storedSessionCountOf(ADA_ID),
                                mails: caseWiring.current.mailDriver.sentMails.length,
                            });
                        }
                    });
                },
            },
        });

        caseWiring.current = wiring;
        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        await Auth.changeEmail(ADA_ID, NEW_EMAIL);

        expect(observedAtTheEvent).toEqual([{ sessions: 0, mails: 0 }]);
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test("the user's reset links, magic links and codes, a change of their own that was waiting among them, are deleted in the transaction that writes the address", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);

        const { statements } = await wiring.database.statementsSentDuring(async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL));
        const writtenAt = statements.indexOf(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE));
        const committedAt = statements.findIndex((statement, position) => position > writtenAt && statement.text === "commit");
        const deletes = statements.slice(writtenAt, committedAt).filter((statement) => statement.text.startsWith("delete from"));

        expect(deletes.map((statement) => [statement.text, statement.parameters])).toEqual([
            [`delete from "${RESET_LINKS_TABLE}" where "${RESET_LINKS_TABLE}"."user_id" = $1`, [ADA_ID]],
            [`delete from "${MAGIC_LINKS_TABLE}" where "${MAGIC_LINKS_TABLE}"."user_id" = $1`, [ADA_ID]],
            [`delete from "${CODES_TABLE}" where "${CODES_TABLE}"."user_id" = $1`, [ADA_ID]],
        ]);
    });
});

describe("Auth.changeEmail() — each option turns off its one default", () =>
{
    test("{ emailVerified: true } marks the new address verified, in the statement that writes it", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);

        const { statements } = await wiring.database.statementsSentDuring(async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL, { emailVerified: true }));

        expect(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE).parameters[1]).toEqual(AuthTestWiring.FROZEN_AT);
    });

    test("{ invalidateSessions: false } leaves the stamp as it was and the user's session alone, which goes on signed in", async () =>
    {
        const { wiring, client } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, TestUsersTable.STORED_STAMP);

        const { statements } = await wiring.database.statementsSentDuring(async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL, { invalidateSessions: false }));

        expect(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE).text).not.toContain("\"sessions_invalidated_stamp\" =");
        expect(wiring.storedSessionCountOf(ADA_ID)).toBe(1);
        expect(await isSignedIn(client)).toBe(true);
    });

    test("{ notifyPreviousAddress: false } sends no notice", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        await Auth.changeEmail(ADA_ID, NEW_EMAIL, { notifyPreviousAddress: false });

        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("{ notifyPreviousAddress: false } still dispatches EmailChangedEvent, which says no notice goes to the old address though it had been verified", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        await Auth.changeEmail(ADA_ID, NEW_EMAIL, { notifyPreviousAddress: false });

        const changed = wiring.events.onlyEventOf(EmailChangedEvent);

        expect([changed.reason, changed.notifiesPreviousAddress]).toEqual(["set", false]);
    });

    test("an account whose address was never verified is changed, and no notice goes to the address nobody proved", async () =>
    {
        const { wiring } = await adaSignedIn({ ada: { emailVerifiedAt: null } });

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);

        const user = await Auth.changeEmail(ADA_ID, NEW_EMAIL);

        expect(TestUsersTable.rowOf(user).id).toBe(ADA_ID);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("the event for a change of a never-verified address says no notice goes to the old address, though the option asked for one", async () =>
    {
        const { wiring } = await adaSignedIn({ ada: { emailVerifiedAt: null } });

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        await Auth.changeEmail(ADA_ID, NEW_EMAIL, { notifyPreviousAddress: true });

        const changed = wiring.events.onlyEventOf(EmailChangedEvent);

        expect([changed.reason, changed.notifiesPreviousAddress]).toEqual(["set", false]);
    });

    test("with no mail class named for the notice, the call throws AuthMailNotConfiguredError before anything is read, unless it sends no notice", async () =>
    {
        const { wiring } = await adaSignedIn({ wiringOptions: { mailClasses: AuthTestWiring.mailClassesWithout("emailChangeNotice") } });

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL), AuthMailNotConfiguredError)
        );

        expect(refusal.declarationKey).toBe("emailChangeNotice");
        expect(statements).toEqual([]);

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);

        expect(TestUsersTable.rowOf(await Auth.changeEmail(ADA_ID, NEW_EMAIL, { notifyPreviousAddress: false })).id).toBe(ADA_ID);
    });
});

describe("Auth.changeEmail() — what it refuses", () =>
{
    test.each([
        ["text that is not an address", "not an address"],
        ["an empty string", ""],
        ["an address of 255 bytes", `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.test`],
        ["an address with a non-ASCII character", "ad\u00e4.new@example.test"],
        ["an address with a control character", "ada.new\u0007@example.test"],
        ["an address with a lone surrogate", "ada.new\uD800@example.test"],
        ["a number", 42],
        ["null", null],
    ])("%s throws UnusableEmailAddressError naming the call and not what it was given, before anything is read", async (_label, unusableAddress) =>
    {
        const { wiring } = await adaSignedIn();

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, unusableAddress as string), UnusableEmailAddressError)
        );

        expect(refusal.call).toBe("Auth.changeEmail()");

        if (typeof unusableAddress === "string" && unusableAddress !== "")
        {
            expect(refusal.message).not.toContain(unusableAddress);
        }

        expect(statements).toEqual([]);
    });

    test.each([
        ["emailVerified", "yes"],
        ["invalidateSessions", 1],
        ["notifyPreviousAddress", null],
        ["emailVerified", {}],
    ])("an option %s of %p throws InvalidAuthOptionError naming that option, before anything is read", async (optionName, optionValue) =>
    {
        const { wiring } = await adaSignedIn();

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(
                async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL, { [optionName]: optionValue } as ChangeEmailOptions),
                InvalidAuthOptionError
            )
        );

        expect(refusal.call).toBe("Auth.changeEmail()");
        expect(refusal.optionName).toBe(optionName);
        expect(statements).toEqual([]);
    });

    test.each([
        ["text", "not-an-id"],
        ["a fraction", 1.5],
        ["a number past the largest safe integer", 2 ** 64],
        ["null", null],
    ])("an id the users table's key could not hold, %s, is UserNotFoundError, and no statement is sent with it", async (_label, unreadableId) =>
    {
        const { wiring } = await adaSignedIn();

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(unreadableId as AuthUserId, NEW_EMAIL), UserNotFoundError)
        );

        expect(refusal.message).toContain("No user matched");
        expect(statements.filter((statement) => statement.text.includes(StatementFragment.locksUserRow))).toEqual([]);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });

    test("an id of no user is UserNotFoundError, once the lock on that id finds no row", async () =>
    {
        const { wiring } = await adaSignedIn();

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(99, NEW_EMAIL), UserNotFoundError)
        );

        expect(refusal.message).not.toContain("99");
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.locksUserRow).parameters[0]).toBe(99);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });

    test.each([
        ["a uuid no user has", "00000000-0000-4000-8000-000000000000", true],
        ["text that is not a uuid", "not-a-uuid", false],
        ["a number", 1, false],
    ])("with a uuid key, %s is UserNotFoundError, read only when it is a uuid", async (_label, userId, isRead) =>
    {
        const { wiring } = await adaSignedIn({
            ada: { id: "6f9619ff-8b86-4d01-b42d-00cf4fc964ff" },
            wiringOptions: { mailClasses: MAIL_CLASSES, sessions: { session: { userIdType: UserIdType.Uuid } } },
        });

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(userId, NEW_EMAIL), UserNotFoundError)
        );

        expect(refusal).toBeInstanceOf(UserNotFoundError);
        expect(statements.some((statement) => statement.text.includes(StatementFragment.locksUserRow))).toBe(isRead);
    });

    test.each([
        ["in capitals", "ADA@EXAMPLE.TEST"],
        ["with white space at each end", " ada@example.test "],
    ])("the account's own address %s throws EmailUnchangedException, and nothing is written", async (_label, ownAddress) =>
    {
        const { wiring } = await adaSignedIn();

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, ownAddress), EmailUnchangedException)
        );

        expect(refusal.errors).toEqual({ email: [EmailUnchangedException.MESSAGE] });
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });

    test("an address another account has throws EmailTakenException, and nothing is written", async () =>
    {
        const { wiring } = await adaSignedIn();

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, BOB_EMAIL), EmailTakenException)
        );

        expect(refusal.errors).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });

    test("a write the unique index refuses, as when another change to the same address stood first, throws EmailTakenException, with the transaction rolled back", async () =>
    {
        const { wiring } = await adaSignedIn();

        wiring.database.failNextStatementContaining(
            AuthStatementAnswers.ADDRESS_WRITE,
            new UniqueViolationError("duplicate key value violates unique constraint", {
                sqlState: "23505",
                sql: "update \"users\"",
                parameterCount: 4,
                constraintName: "users_email_unique",
            })
        );

        const { result: refusal, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL), EmailTakenException)
        );
        const writtenAt = statements.indexOf(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE));

        expect(refusal.errors).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect(statements.slice(writtenAt).map((statement) => statement.text)).toContain("rollback");
    });

    test("none of the refused calls changed the user, signed them out, sent a mail or dispatched an event", async () =>
    {
        const { wiring, client } = await adaSignedIn();

        const { statements } = await wiring.database.statementsSentDuring(async () =>
        {
            await FailureCapture.rejection(async () => await Auth.changeEmail(99, NEW_EMAIL));
            await FailureCapture.rejection(async () => await Auth.changeEmail("not-an-id", NEW_EMAIL));
            await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, "ADA@example.test"));
            await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, BOB_EMAIL));
            await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, "not an address"));
            await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL, { emailVerified: "yes" } as unknown as ChangeEmailOptions));
        });

        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(wiring.storedSessionCountOf(ADA_ID)).toBe(1);
        expect(await isSignedIn(client)).toBe(true);
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect(wiring.events.eventsOf(EmailChangedEvent)).toEqual([]);
    });
});

describe("Auth.changeEmail() — a revocation that fails", () =>
{
    test("the failure is thrown once the event has gone out and the notice was handed over, and the address is changed all the same", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);

        const revocationFailure = new Error("the session store refused the delete on purpose");

        wiring.sessionStore.failNext("deleteForUser", revocationFailure);

        const { result: thrown, statements } = await wiring.database.statementsSentDuring(
            async () => await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL))
        );
        const writtenAt = statements.indexOf(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE));

        expect(thrown).toBe(revocationFailure);
        expect(statements.slice(writtenAt).map((statement) => statement.text)).toContain("commit");
        expect(wiring.events.eventsOf(EmailChangedEvent)).toHaveLength(1);
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA_EMAIL).kind).toBe("email-change-notice");
    });

    test("the failure is logged with what becomes of the sessions and streams it missed, naming the user's id and neither address", async () =>
    {
        const { wiring } = await adaSignedIn();

        AuthStatementAnswers.addressWritten(wiring.database, NEW_STAMP);
        wiring.sessionStore.failNext("deleteForUser", new Error("the session store refused the delete on purpose"));
        await FailureCapture.rejection(async () => await Auth.changeEmail(ADA_ID, NEW_EMAIL));

        const failureRecord = (await recordsCapturedOnChannel(wiring.log, "Auth"))
            .find((record) => record.message.includes("their sessions could not be revoked"));

        expect(failureRecord?.level).toBe(LogLevel.ERROR);
        expect(failureRecord?.message).toContain("auth.streams.recheckInterval");
        expect(failureRecord?.context["userId"]).toBe(ADA_ID);
        expect(JSON.stringify(failureRecord?.context)).not.toContain(ADA_EMAIL);
        expect(JSON.stringify(failureRecord?.context)).not.toContain(NEW_EMAIL);
    });
});
