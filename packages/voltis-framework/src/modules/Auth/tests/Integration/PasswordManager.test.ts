import { describe, expect, test } from "bun:test";
import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthTransactionRefusal } from "#voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { FirstPasswordLinkOutcome } from "#voltis/modules/Auth/Enums/FirstPasswordLinkOutcome";
import { PasswordChangeReason } from "#voltis/modules/Auth/Enums/PasswordChangeReason";
import { AuthInTransactionError } from "#voltis/modules/Auth/Errors/AuthInTransactionError";
import { AuthMailNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { InvalidAuthOptionError } from "#voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { UnusablePasswordError } from "#voltis/modules/Auth/Errors/UnusablePasswordError";
import { UserNotFoundError } from "#voltis/modules/Auth/Errors/UserNotFoundError";
import { EmailVerifiedEvent } from "#voltis/modules/Auth/Events/EmailVerifiedEvent";
import { PasswordChangedEvent } from "#voltis/modules/Auth/Events/PasswordChangedEvent";
import { PasswordResetRequestedEvent } from "#voltis/modules/Auth/Events/PasswordResetRequestedEvent";
import { InvalidResetLinkException } from "#voltis/modules/Auth/Exceptions/InvalidResetLinkException";
import { SendAuthMailJob } from "#voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { Passwords } from "#voltis/modules/Auth/Passwords";
import type { AuthUserId } from "#voltis/modules/Auth/Types/AuthUserId";
import type { ResetPasswordInput } from "#voltis/modules/Auth/Types/ResetPasswordInput";
import type { SetPasswordOptions } from "#voltis/modules/Auth/Types/SetPasswordOptions";
import { Hasher } from "#voltis/modules/Hashing/Hasher";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthMailReading } from "#voltis/modules/Testing/Internal/Auth/AuthMailReading";
import type { ReadAuthMail } from "#voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthStatementAnswers } from "#voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "#voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { FakeOrmStatement } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * `PasswordManager`, behind the `Passwords` facade, wired as a booted
 * app wires it: the reset link and the first-password link it mails,
 * `reset()` with the token such a link carries, `set()` and `verify()`.
 * These calls are how a person who lost their password takes their
 * account back, so a mistake in them hands an account to whoever holds
 * a stale link, or leaves an attacker's session alive after the reset.
 *
 * The cases pin the order of each call's checks (the transaction, the
 * options and the new password before any token or address is read),
 * one answer for every address, the link's token stored only as a hash,
 * the new hash and a new sessions-invalidated stamp written in one
 * statement, the sessions revoked or kept, the events, and what a
 * revocation that fails leaves behind. The fake database evaluates no
 * condition of a DELETE or an UPDATE, so a case that needs a link to be
 * found usable scripts the answer Postgres gives, and the live tier
 * shows what Postgres itself makes of each statement.
 */

const PASSWORD = "correct horse battery staple";

const NEW_PASSWORD = "a passphrase nobody has used before";

const ADA = "ada@example.test";

/** The stamp the database gives a user when a write asks it for a new one, as the text of a UUID. */
const REPLACED_STAMP = "0b5e8a63-2f4d-4c1a-9e77-3d2c1b0a9f8e";

const MINUTE_MS = 60_000;

/** The longest address an account can have: 254 bytes, with every label of its domain within 63. */
const LONGEST_ADDRESS = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(56)}.test`;

/** One byte longer than any address an account can have. */
const ADDRESS_ONE_BYTE_TOO_LONG = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.test`;

/** What the reset route is posted: the link page's token, the new password and the call's options, as untyped JSON. */
type ResetRequestBody = {
    readonly token: unknown;
    readonly password: unknown;
    readonly options?: unknown;
};

AuthTestWiring.installIsolation();

/** Answers who the request is signed in as, behind the auth group. */
function showSignedInUser(context: RouteContext): HttpResponse
{
    return context.response.json({ id: String(TestUsersTable.rowOf(context.user).id) });
}

/** Sets a new password with the token a link carried, as the page a reset link opens posts it. */
async function resetWithPostedToken(context: RouteContext): Promise<HttpResponse>
{
    const body = await context.request.json<ResetRequestBody>();

    await Passwords.reset({ token: body.token, password: body.password } as ResetPasswordInput, body.options as SetPasswordOptions | undefined);

    return context.response.noContent();
}

/**
 * A wiring whose fake database holds Ada, id 1, with a hash of
 * `PASSWORD` and a verified address unless a case says otherwise, and
 * the routes the cases send requests to. The hash made for her row is
 * not counted.
 */
async function wiringWithAda(
    ada: { readonly hasPassword?: boolean; readonly isVerified?: boolean } = {},
    options: AuthTestWiringOptions = {}
): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({
        passwordHash: ada.hasPassword === false ? null : await wiring.hashes.make(PASSWORD),
        emailVerifiedAt: ada.isVerified === false ? null : TestUsersTable.STORED_AT,
    })]);
    wiring.signInRoute();
    wiring.authRoute("GET", "/me", showSignedInUser);
    wiring.webRoute("POST", "/reset", resetWithPostedToken);
    wiring.hashes.resetCounts();

    return wiring;
}

/** The token an auth email's link carried. Fails loud for an email that carried none. */
function tokenOf(mail: ReadAuthMail): string
{
    if (mail.token === null)
    {
        throw new Error(`The ${mail.kind} email carried no token.`);
    }

    return mail.token;
}

/** Sends Ada a reset link inside the call, and answers the token her email carried. */
async function mailedResetToken(wiring: AuthTestWiring): Promise<string>
{
    await Passwords.sendResetLink(ADA);

    return tokenOf(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA));
}

/** The statements sent since `fromIndex`, by their text. */
function statementTextsSince(wiring: AuthTestWiring, fromIndex: number): readonly string[]
{
    return wiring.database.statements().slice(fromIndex).map((statement) => statement.text);
}

/** The one UPDATE of the users table that wrote a password hash. Fails loud when there was not exactly one. */
function passwordWriteOf(wiring: AuthTestWiring): FakeOrmStatement
{
    const passwordWrites = wiring.database.statements().filter((statement) => statement.text.startsWith('update "users" set "password_hash"'));
    const [passwordWrite] = passwordWrites;

    if (passwordWrite === undefined || passwordWrites.length !== 1)
    {
        throw new Error(`Expected one write of a password hash, and ${String(passwordWrites.length)} were sent.`);
    }

    return passwordWrite;
}

/** How many statements wrote to the users table. */
function writesToUsersTable(wiring: AuthTestWiring): number
{
    return wiring.database.statements().filter((statement) => statement.text.startsWith('update "users"')).length;
}

/** The sessions the session store holds for Ada. */
function storedSessionsOfAda(wiring: AuthTestWiring): readonly SessionRecord[]
{
    return wiring.sessionStore.storedRecords().filter((record) => String(record.userId) === "1");
}

/** The two password events a case reads, in the order they were dispatched. */
function passwordEventsHeard(wiring: AuthTestWiring): readonly string[]
{
    return wiring.events.namesHeard().filter((eventName) => eventName === "PasswordChangedEvent" || eventName === "EmailVerifiedEvent");
}

/** A wiring in which Ada is signed in on one device and holds a mailed link, and the session store's next revocation fails. */
async function resetWhoseRevocationFails(): Promise<{ readonly wiring: AuthTestWiring; readonly laptop: SignedInClient; readonly token: string }>
{
    const wiring = await wiringWithAda();
    const laptop = await wiring.signedInClient(ADA, PASSWORD);
    const token = await mailedResetToken(wiring);

    wiring.sessionStore.failNext("deleteForUser", new Error("The session store was made unreachable on purpose."));
    AuthStatementAnswers.resetLinkUsable(wiring.database);
    AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);

    return { wiring: wiring, laptop: laptop, token: token };
}

/** Each value a call that sets a password must refuse as a new password, none of which can be hashed as one. */
const UNUSABLE_PASSWORDS: readonly (readonly [string, unknown])[] = [
    ["the empty string", ""],
    ["a lone surrogate", "pass\uD800word"],
    ["a number", 12_345_678],
    ["null", null],
    ["an object", { password: PASSWORD }],
];

/** Values a user id cannot be for a table with a `bigint` key, each run as no query. */
const IDS_OUTSIDE_THE_BIGINT_DOMAIN: readonly (readonly [string, unknown])[] = [
    ["one past the largest bigint", "9223372036854775808"],
    ["text that is no number", "ada"],
    ["a fraction", 1.5],
    ["null", null],
    ["an object", { id: 1 }],
];

/** The three requests that must answer as the one that sent a link did: none of them says whether an account exists. */
const ADDRESSES_ANSWERED_ALIKE: readonly (readonly [string, string])[] = [
    ["an address with no account", "nobody@example.test"],
    ["text that is no address", "not an address"],
    ["the user's address, asked for again within the two minutes", ADA],
];

describe("Passwords.sendResetLink() — the link it mails", () =>
{
    test("mails the user a link to the app's reset page on app.url, carrying a 43-character token as its `token` parameter", async () =>
    {
        const wiring = await wiringWithAda();

        await Passwords.sendResetLink(ADA);

        const resetMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA);

        expect(resetMail.kind).toBe("password-reset");
        expect(resetMail.link).toStartWith(`${AuthTestWiring.APPLICATION_URL}/reset-password?token=`);
        expect(tokenOf(resetMail)).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    });

    test("the link lasts ten minutes, an expiry the INSERT computes from the database's clock rather than binding the app's time", async () =>
    {
        const wiring = await wiringWithAda();

        await Passwords.sendResetLink(ADA);

        const resetMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA);
        const linkInsert = wiring.database.statements().find((statement) => statement.text.startsWith('insert into "reset_tokens"'));

        expect(resetMail.expiresAtMs).toBe(AuthTestWiring.FROZEN_AT.toEpochMilliseconds() + 10 * MINUTE_MS);
        expect(linkInsert?.text).toContain("now() + $5::interval");
        expect(linkInsert?.parameters[4]).toBe("PT600S");
    });

    test("the reset tokens table is given the token's SHA-512 hash and the address the link was mailed to, and no statement binds the token itself", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);
        const [storedLink] = wiring.database.insertedRowsSoFar().filter((inserted) => inserted.tableName === "reset_tokens");

        expect(storedLink?.cells.get("token_hash")).toBe(Hasher.sha512(token));
        expect(storedLink?.cells.get("email")).toBe(ADA);
        expect(wiring.database.statements().flatMap((statement) => statement.parameters)).not.toContain(token);
    });

    test("queued, it pushes one SendAuthMailJob that carries the kind of email and the user's id, and no token, code or link", async () =>
    {
        const wiring = await wiringWithAda({}, { auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } } });

        await Passwords.sendResetLink(ADA);

        expect(wiring.jobs.pushes.map((push) => [push.jobClass, push.payload])).toEqual([
            [SendAuthMailJob, { kind: AuthMailKind.PasswordReset, userId: 1 }],
        ]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect(wiring.database.insertedRowsSoFar()).toEqual([]);
    });
});

describe("Passwords.sendResetLink() — one answer for every address", () =>
{
    test.each(ADDRESSES_ANSWERED_ALIKE)("%s resolves with nothing, as the request that sent a link did", async (_label, emailAddress) =>
    {
        await wiringWithAda();

        const firstAnswer = await Passwords.sendResetLink(ADA);

        expect(await Passwords.sendResetLink(emailAddress)).toBe(firstAnswer);
        expect(firstAnswer).toBeUndefined();
    });

    test.each(ADDRESSES_ANSWERED_ALIKE)("%s sends no email and makes no link", async (_label, emailAddress) =>
    {
        const wiring = await wiringWithAda();

        await Passwords.sendResetLink(ADA);
        await Passwords.sendResetLink(emailAddress);

        expect(wiring.mailDriver.sentMails).toHaveLength(1);
        expect(wiring.database.insertedRowsSoFar().filter((inserted) => inserted.tableName === "reset_tokens")).toHaveLength(1);
    });

    test("an email the mailer could not send is answered as every address is, and the link made for it is deleted", async () =>
    {
        const wiring = await wiringWithAda();

        wiring.mailDriver.failNextSendWith(new Error("The mail server refused the message on purpose."));

        expect(await Passwords.sendResetLink(ADA)).toBeUndefined();

        const [madeLink] = wiring.database.insertedRowsSoFar().filter((inserted) => inserted.tableName === "reset_tokens");
        const linkDeletions = wiring.database.statements().filter((statement) => statement.text === 'delete from "reset_tokens" where "reset_tokens"."id" = $1');

        expect(linkDeletions.map((statement) => statement.parameters)).toEqual([[madeLink?.cells.get("id")]]);
        expect(wiring.events.eventsOf(PasswordResetRequestedEvent)).toEqual([]);
    });

    test("queued, an address asked for again within the two minutes pushes no job, so a worker sends nothing either", async () =>
    {
        const wiring = await wiringWithAda({}, { auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } } });

        // The link a worker made for Ada a moment ago, which the gap is read from.
        wiring.database.hold("reset_tokens", [{ user_id: 1, email: ADA, created_at: AuthTestWiring.FROZEN_AT }]);

        await Passwords.sendResetLink(ADA);
        await Passwords.sendResetLink("nobody@example.test");

        expect(wiring.jobs.pushes).toEqual([]);
    });

    test.each([
        ["one byte longer than an address can be", ADDRESS_ONE_BYTE_TOO_LONG],
        ["a non-ASCII character", "ad\u00e4@example.test"],
        ["a control character", "ada\x07@example.test"],
        ["a lone surrogate", "ada\uD800@example.test"],
        ["a space inside it", "ada lovelace@example.test"],
        ["the empty string", ""],
        ["a number", 42],
        ["null", null],
        ["an object", { $ne: "" }],
        ["an array", [ADA]],
    ] as const)("a value that is no address (%s) resolves with nothing, and runs no query", async (_label, candidate) =>
    {
        const wiring = await wiringWithAda();

        expect(await Passwords.sendResetLink(candidate as string)).toBeUndefined();
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test.each([
        ["the longest address an account can have", LONGEST_ADDRESS, LONGEST_ADDRESS],
        ["white space at each end", " \tada@example.test ", ADA],
        ["upper case", "ADA@EXAMPLE.TEST", "ADA@EXAMPLE.TEST"],
    ] as const)("an address with %s is looked up trimmed and in its own letter case, since the address column compares without regard to case", async (_label, candidate, lookedUpAddress) =>
    {
        const wiring = await wiringWithAda();

        expect(await Passwords.sendResetLink(candidate)).toBeUndefined();

        const [userLookup] = wiring.database.statements();

        expect(userLookup?.text).toContain('from "users" where "users"."email" = $1');
        expect(userLookup?.parameters[0]).toBe(lookedUpAddress);
    });
});

describe("Passwords.sendResetLink() — refused before any address is looked up", () =>
{
    test.each([
        ["an address with an account", ADA],
        ["an address with none", "nobody@example.test"],
    ] as const)("with no mail class named for the reset email, %s is refused with AuthMailNotConfiguredError naming the key to add, and no query runs", async (_label, emailAddress) =>
    {
        const wiring = await wiringWithAda({}, { mailClasses: AuthTestWiring.mailClassesWithout("passwordReset") });

        const refusal = await FailureCapture.rejection(async () => await Passwords.sendResetLink(emailAddress), AuthMailNotConfiguredError);

        expect(refusal.declarationKey).toBe("passwordReset");
        expect(refusal.baseClassName).toBe("PasswordResetMail");
        expect(wiring.database.statements()).toEqual([]);
    });

    test.each([
        ["an address with an account", ADA],
        ["an address with none", "nobody@example.test"],
    ] as const)("sent inside the call, %s is refused inside a database transaction, naming auth.mail.queued, before the address is looked up", async (_label, emailAddress) =>
    {
        const wiring = await wiringWithAda();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.database.manager.connection().transaction(async () => await Passwords.sendResetLink(emailAddress)),
            AuthInTransactionError
        );

        expect(refusal.refusal).toBe(AuthTransactionRefusal.DirectMailInsideTransaction);
        expect(refusal.message).toContain("auth.mail.queued");
        expect(wiring.database.statements().some((statement) => statement.text.includes('from "users"'))).toBe(false);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });
});

describe("Passwords.reset() — a link that works", () =>
{
    test("is answered 204 through its route, and leaves the caller a guest", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);
        const visitor = wiring.client();

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);

        const reset = await visitor.send("POST", "/reset", { json: { token: token, password: NEW_PASSWORD } });

        expect(reset.response.status).toBe(204);
        expect(reset.context.auth.user).toBeNull();
        expect((await visitor.send("GET", "/me")).response.status).toBe(401);
    });

    test("writes the new hash and a new sessions-invalidated stamp in one UPDATE of the user's row", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD });

        expect(passwordWriteOf(wiring).text).toStartWith('update "users" set "password_hash" = $1, "sessions_invalidated_stamp" = gen_random_uuid()::text,');
        expect(writesToUsersTable(wiring)).toBe(1);
    });

    test("the hash it writes verifies the new password and not the old one, so only the new password signs in afterwards", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD });

        const writtenHash = String(passwordWriteOf(wiring).parameters[0]);

        expect(await wiring.hashes.verify(NEW_PASSWORD, writtenHash)).toBe(true);
        expect(await wiring.hashes.verify(PASSWORD, writtenHash)).toBe(false);
    });

    test("signs the user out on every device: each session's row is deleted, and its next request is a guest's", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await wiring.signedInClient(ADA, PASSWORD);
        const phone = await wiring.signedInClient(ADA, PASSWORD);
        const token = await mailedResetToken(wiring);

        expect(storedSessionsOfAda(wiring)).toHaveLength(2);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD });

        expect(storedSessionsOfAda(wiring)).toEqual([]);
        expect((await laptop.send("GET", "/me")).response.status).toBe(401);
        expect((await phone.send("GET", "/me")).response.status).toBe(401);
    });

    test("dispatches PasswordChangedEvent with the reason `reset` and the sessions ended, and no EmailVerifiedEvent for an address already verified", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD });

        const passwordChanged = wiring.events.onlyEventOf(PasswordChangedEvent);

        expect([passwordChanged.userId, passwordChanged.reason, passwordChanged.endedSessions]).toEqual([1, PasswordChangeReason.Reset, true]);
        expect(passwordEventsHeard(wiring)).toEqual(["PasswordChangedEvent"]);
    });

    test("deletes the user's reset links and magic links in the transaction that writes the hash, so no earlier link outlives the new password", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);
        const startIndex = wiring.database.statements().length;

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD });

        const resetStatements = statementTextsSince(wiring, startIndex);
        const hashWriteIndex = resetStatements.findIndex((statementText) => statementText.startsWith('update "users" set "password_hash"'));

        expect(resetStatements.slice(hashWriteIndex + 1, hashWriteIndex + 3)).toEqual([
            'delete from "reset_tokens" where "reset_tokens"."user_id" = $1',
            'delete from "magic_login_links" where "magic_login_links"."user_id" = $1',
        ]);
        expect(resetStatements.indexOf("commit")).toBeGreaterThan(hashWriteIndex + 2);
    });

    test("a link already used once, which the DELETE … RETURNING no longer finds, is refused with the one message and writes no password", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD });

        // The fake still holds the link's row, so the second use reaches
        // the DELETE, which Postgres answers with no row once it is used.
        const secondUse = await FailureCapture.rejection(async () => await Passwords.reset({ token: token, password: PASSWORD }), InvalidResetLinkException);

        expect(secondUse.errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
        expect(writesToUsersTable(wiring)).toBe(1);
        expect(wiring.events.eventsOf(PasswordChangedEvent)).toHaveLength(1);
    });

    test("the new hash is made once the link is found, and before the user's row is locked, so the lock is never held while a password is hashed", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);
        const hashesMadeWhenLocked: number[] = [];

        wiring.hashes.resetCounts();
        wiring.database.whileAnsweringNextStatementContaining("for update", () =>
        {
            hashesMadeWhenLocked.push(wiring.hashes.hashCount);
        });
        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD });

        expect(hashesMadeWhenLocked).toEqual([1]);
        expect(wiring.hashes.hashCount).toBe(1);
    });
});

describe("Passwords.reset() — a token that sets no password", () =>
{
    test.each([
        ["one character short", "A".repeat(42)],
        ["one character over", "A".repeat(44)],
        ["a character outside its alphabet", `${"A".repeat(42)}+`],
        ["base64 padding", `${"A".repeat(42)}=`],
        ["the empty string", ""],
        ["a number", 42],
        ["null", null],
        ["an object", { $ne: "" }],
        ["an array", ["A".repeat(43)]],
    ] as const)("a token that cannot be one (%s) is refused with the one message, before any query and before any hash is made", async (_label, candidate) =>
    {
        const wiring = await wiringWithAda();

        const refusal = await FailureCapture.rejection(
            async () => await Passwords.reset({ token: candidate, password: NEW_PASSWORD } as unknown as ResetPasswordInput),
            InvalidResetLinkException
        );

        expect(refusal.errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.hashes.hashCount).toBe(0);
    });

    test("a token of the right shape that no link has is refused with the one message, after one read and with no row locked", async () =>
    {
        const wiring = await wiringWithAda();

        await FailureCapture.rejection(async () => await Passwords.reset({ token: "A".repeat(43), password: NEW_PASSWORD }), InvalidResetLinkException);

        expect(statementTextsSince(wiring, 0)).toEqual([
            'select "reset_tokens"."user_id" as "c0" from "reset_tokens" where "reset_tokens"."token_hash" = $1 and "reset_tokens"."expires_at" > now() limit $2',
        ]);
        expect(wiring.hashes.hashCount).toBe(0);
    });

    test("a link whose user no longer has a live row, as a retired user's has not, is refused with the one message and nothing is written", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);

        wiring.database.answerNoRowsToNextStatementContaining("for update");

        await FailureCapture.rejection(async () => await Passwords.reset({ token: token, password: NEW_PASSWORD }), InvalidResetLinkException);

        expect(wiring.database.writeStatements().filter((statementText) => statementText.startsWith('delete from "reset_tokens" where "reset_tokens"."token_hash"'))).toEqual([]);
        expect(writesToUsersTable(wiring)).toBe(0);
    });

    test.each([
        ["a link Postgres no longer finds usable: expired, replaced, used, or mailed to an address the account has left", "no-usable-link"],
        ["a retired user's link", "no-live-user"],
        ["a token no link has", "unknown-token"],
        ["text that is no token", "not-a-token"],
        ["a token that is not text", "not-text"],
    ] as const)("%s is answered through the route as one 422 on the token field, word for word, and changes no password", async (_label, refusalPath) =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);
        const postedTokens: Readonly<Record<typeof refusalPath, unknown>> = {
            "no-usable-link": token,
            "no-live-user": token,
            "unknown-token": "A".repeat(43),
            "not-a-token": "not a token",
            "not-text": { $ne: "" },
        };

        if (refusalPath === "no-live-user")
        {
            wiring.database.answerNoRowsToNextStatementContaining("for update");
        }

        const refused = await wiring.client().send("POST", "/reset", { json: { token: postedTokens[refusalPath], password: NEW_PASSWORD } });

        expect(refused.response.status).toBe(422);
        expect((await refused.response.json() as { errors: unknown }).errors).toEqual({ token: [InvalidResetLinkException.MESSAGE] });
        expect(writesToUsersTable(wiring)).toBe(0);
    });
});

describe("Passwords.reset() — the options and the new password are judged before the token", () =>
{
    test.each([
        ["text", "no"],
        ["the text true", "true"],
        ["a number", 0],
        ["null", null],
        ["an object", {}],
    ] as const)("an invalidateSessions option that is not true or false (%s) is refused with InvalidAuthOptionError naming it, before any query", async (_label, optionValue) =>
    {
        const wiring = await wiringWithAda();

        const refusal = await FailureCapture.rejection(
            async () => await Passwords.reset({ token: "A".repeat(43), password: NEW_PASSWORD }, { invalidateSessions: optionValue } as unknown as SetPasswordOptions),
            InvalidAuthOptionError
        );

        expect([refusal.call, refusal.optionName]).toEqual(["Passwords.reset()", "invalidateSessions"]);
        expect(wiring.database.statements()).toEqual([]);
    });

    test("an option that is not true or false is answered through the route as a 500 whose body names nothing of the server", async () =>
    {
        const wiring = await wiringWithAda();

        const refused = await wiring.client().send("POST", "/reset", {
            json: { token: "A".repeat(43), password: NEW_PASSWORD, options: { invalidateSessions: "no" } },
        });
        const body = await refused.response.text();

        expect(refused.response.status).toBe(500);
        expect(body).not.toContain("invalidateSessions");
        expect(body).not.toContain("Passwords.reset()");
    });

    test.each(UNUSABLE_PASSWORDS)("a new password that cannot be one (%s) is refused with UnusablePasswordError before the token is read, and its message holds no password", async (_label, password) =>
    {
        const wiring = await wiringWithAda();

        // A token that would itself be refused: the password is judged first.
        const refusal = await FailureCapture.rejection(
            async () => await Passwords.reset({ token: "not a token", password: password } as unknown as ResetPasswordInput),
            UnusablePasswordError
        );

        expect(refusal.call).toBe("Passwords.reset()");
        expect(refusal.message).not.toContain("pass\uD800word");
        expect(refusal.message).not.toContain(PASSWORD);
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.hashes.hashCount).toBe(0);
    });
});

describe("Passwords.reset() — told to keep the sessions", () =>
{
    test("on a verified account, { invalidateSessions: false } leaves the stamp as it was, and the user's session goes on", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await wiring.signedInClient(ADA, PASSWORD);
        const token = await mailedResetToken(wiring);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, TestUsersTable.STORED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD }, { invalidateSessions: false });

        expect(passwordWriteOf(wiring).text).not.toContain('"sessions_invalidated_stamp" = ');
        expect(wiring.sessionStore.callsOf("deleteForUser")).toBe(0);
        expect((await laptop.send("GET", "/me")).response.status).toBe(200);
    });

    test("PasswordChangedEvent then says no session was ended", async () =>
    {
        const wiring = await wiringWithAda();
        const token = await mailedResetToken(wiring);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, TestUsersTable.STORED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD }, { invalidateSessions: false });

        expect(wiring.events.onlyEventOf(PasswordChangedEvent).endedSessions).toBe(false);
    });
});

describe("Passwords.reset() — an account whose address was never verified", () =>
{
    test("told to keep the sessions, it ends every session all the same and marks the address verified, in the statement that writes the hash", async () =>
    {
        const wiring = await wiringWithAda({ isVerified: false });
        const laptop = await wiring.signedInClient(ADA, PASSWORD);
        const token = await mailedResetToken(wiring);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD }, { invalidateSessions: false });

        const passwordWrite = passwordWriteOf(wiring);

        expect(passwordWrite.text).toContain('"sessions_invalidated_stamp" = gen_random_uuid()::text');
        expect(passwordWrite.text).toContain('"email_verified_at" = $2');
        expect(storedSessionsOfAda(wiring)).toEqual([]);
        expect((await laptop.send("GET", "/me")).response.status).toBe(401);
    });

    test("dispatches PasswordChangedEvent with the sessions ended, then EmailVerifiedEvent", async () =>
    {
        const wiring = await wiringWithAda({ isVerified: false });
        const token = await mailedResetToken(wiring);

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD }, { invalidateSessions: false });

        expect(passwordEventsHeard(wiring)).toEqual(["PasswordChangedEvent", "EmailVerifiedEvent"]);
        expect(wiring.events.onlyEventOf(PasswordChangedEvent).endedSessions).toBe(true);
        expect(wiring.events.onlyEventOf(EmailVerifiedEvent).userId).toBe(1);
    });
});

describe("Passwords.reset() — a revocation of the sessions that fails", () =>
{
    test("throws the store's failure once PasswordChangedEvent has gone out", async () =>
    {
        const { wiring, token } = await resetWhoseRevocationFails();

        const failure = await FailureCapture.rejection(async () => await Passwords.reset({ token: token, password: NEW_PASSWORD }), Error);

        expect(failure.message).toBe("The session store was made unreachable on purpose.");
        expect(wiring.events.onlyEventOf(PasswordChangedEvent).endedSessions).toBe(true);
    });

    test("logs the failure on the Auth channel as an error, with the user's id", async () =>
    {
        const { wiring, token } = await resetWhoseRevocationFails();

        await FailureCapture.rejection(async () => await Passwords.reset({ token: token, password: NEW_PASSWORD }));
        await log().flush();

        const failureRecords = wiring.log.records().filter((record) => record.channel === "Auth" && record.levelName === "ERROR");

        expect(failureRecords).toHaveLength(1);
        expect(failureRecords[0]?.context["userId"]).toBe(1);
        expect(failureRecords[0]?.message).toContain("could not be revoked");
    });

    test("is answered through the route as a 500 whose body names nothing of the server", async () =>
    {
        const { wiring, token } = await resetWhoseRevocationFails();

        const answered = await wiring.client().send("POST", "/reset", { json: { token: token, password: NEW_PASSWORD } });

        expect(answered.response.status).toBe(500);
        expect(await answered.response.text()).not.toContain("on purpose");
    });

    test("the password was changed all the same: the transaction that wrote the hash committed before the revocation ran", async () =>
    {
        const { wiring, token } = await resetWhoseRevocationFails();
        const startIndex = wiring.database.statements().length;

        await FailureCapture.rejection(async () => await Passwords.reset({ token: token, password: NEW_PASSWORD }));

        const resetStatements = statementTextsSince(wiring, startIndex);

        expect(resetStatements.filter((statementText) => statementText.startsWith('update "users" set "password_hash"'))).toHaveLength(1);
        expect(resetStatements.at(-1)).toBe("commit");
        expect(resetStatements).not.toContain("rollback");
    });

    test("the session the revocation missed is kept, and its next request ends it under the stamp the write replaced, deleting its row", async () =>
    {
        const { wiring, laptop, token } = await resetWhoseRevocationFails();

        await FailureCapture.rejection(async () => await Passwords.reset({ token: token, password: NEW_PASSWORD }));

        expect(storedSessionsOfAda(wiring)).toHaveLength(1);

        AuthStatementAnswers.nextUserReadWithStamp(wiring.database, REPLACED_STAMP);

        expect((await laptop.send("GET", "/me")).response.status).toBe(401);
        expect(storedSessionsOfAda(wiring)).toEqual([]);
    });
});

describe("Passwords.sendFirstPasswordLink()", () =>
{
    test("for an account with no password, answers `requested` and mails a link to the set-password page on app.url", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        expect(await Passwords.sendFirstPasswordLink(1)).toEqual({ outcome: FirstPasswordLinkOutcome.Requested });

        const firstPasswordMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA);

        expect(firstPasswordMail.kind).toBe("first-password");
        expect(firstPasswordMail.link).toStartWith(`${AuthTestWiring.APPLICATION_URL}/set-password?token=`);
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test("the link lasts a day", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        await Passwords.sendFirstPasswordLink(1);

        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA).expiresAtMs).toBe(AuthTestWiring.FROZEN_AT.toEpochMilliseconds() + 24 * 60 * MINUTE_MS);
    });

    test("the link is a row of the reset tokens table, and no PasswordResetRequestedEvent is dispatched for it", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        await Passwords.sendFirstPasswordLink(1);

        expect(wiring.database.insertedRowsSoFar().map((inserted) => inserted.tableName)).toEqual(["reset_tokens"]);
        expect(wiring.events.eventsOf(PasswordResetRequestedEvent)).toEqual([]);
    });

    test("asked for again within the two minutes, it answers `too-soon` and sends nothing", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        await Passwords.sendFirstPasswordLink(1);

        expect(await Passwords.sendFirstPasswordLink(1)).toEqual({ outcome: FirstPasswordLinkOutcome.TooSoon });
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test("for an account that has a password, it answers `already-has-password`, and makes and sends nothing", async () =>
    {
        const wiring = await wiringWithAda();

        expect(await Passwords.sendFirstPasswordLink(1)).toEqual({ outcome: FirstPasswordLinkOutcome.AlreadyHasPassword });
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect(wiring.database.insertedRowsSoFar()).toEqual([]);
    });

    test("queued, for an account that has a password it answers `already-has-password` from its own check and pushes no job, so the app is never told a link was asked for", async () =>
    {
        const wiring = await wiringWithAda({}, { auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } } });

        expect(await Passwords.sendFirstPasswordLink(1)).toEqual({ outcome: FirstPasswordLinkOutcome.AlreadyHasPassword });
        expect(wiring.jobs.pushes).toEqual([]);
    });

    test("for an id no user has, it throws UserNotFoundError and sends nothing", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        await FailureCapture.rejection(async () => await Passwords.sendFirstPasswordLink(99), UserNotFoundError);

        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test.each(IDS_OUTSIDE_THE_BIGINT_DOMAIN)("for an id the key cannot hold (%s), it throws UserNotFoundError and runs no query", async (_label, userId) =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        await FailureCapture.rejection(async () => await Passwords.sendFirstPasswordLink(userId as AuthUserId), UserNotFoundError);

        expect(wiring.database.statements()).toEqual([]);
    });

    test.each([
        ["text that is no uuid", "not-a-uuid"],
        ["a uuid one character short", "0b5e8a63-2f4d-4c1a-9e77-3d2c1b0a9f8"],
        ["a number", 1],
    ] as const)("with a uuid key, an id the key cannot hold (%s) throws UserNotFoundError and runs no query", async (_label, userId) =>
    {
        const wiring = await AuthTestWiring.create({ sessions: { session: { userIdType: SessionUserIdType.Uuid } } });

        await FailureCapture.rejection(async () => await Passwords.sendFirstPasswordLink(userId as AuthUserId), UserNotFoundError);

        expect(wiring.database.statements()).toEqual([]);
    });

    test("with a uuid key, a uuid no user has is looked up, and throws UserNotFoundError", async () =>
    {
        const wiring = await AuthTestWiring.create({ sessions: { session: { userIdType: SessionUserIdType.Uuid } } });

        await FailureCapture.rejection(async () => await Passwords.sendFirstPasswordLink(REPLACED_STAMP), UserNotFoundError);

        expect(wiring.database.statements().map((statement) => statement.parameters[0])).toEqual([REPLACED_STAMP]);
    });

    test("used, it sets the password once, ending every session and marking the address verified in the statement that writes the hash", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        await Passwords.sendFirstPasswordLink(1);

        const token = tokenOf(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA));

        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: token, password: NEW_PASSWORD });

        expect(passwordWriteOf(wiring).text).toContain('"sessions_invalidated_stamp" = gen_random_uuid()::text');
        expect(passwordWriteOf(wiring).text).toContain('"email_verified_at" = $2');
        await FailureCapture.rejection(async () => await Passwords.reset({ token: token, password: PASSWORD }), InvalidResetLinkException);
        expect(writesToUsersTable(wiring)).toBe(1);
    });

    test("used, it dispatches PasswordChangedEvent, then EmailVerifiedEvent", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        await Passwords.sendFirstPasswordLink(1);
        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.reset({ token: tokenOf(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA)), password: NEW_PASSWORD });

        expect(passwordEventsHeard(wiring)).toEqual(["PasswordChangedEvent", "EmailVerifiedEvent"]);
    });
});

describe("Passwords.set()", () =>
{
    test("writes the new hash and a new sessions-invalidated stamp in the one UPDATE of the user's row", async () =>
    {
        const wiring = await wiringWithAda();

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.set(1, NEW_PASSWORD);

        const passwordWrite = passwordWriteOf(wiring);

        expect(passwordWrite.text).toStartWith('update "users" set "password_hash" = $1, "sessions_invalidated_stamp" = gen_random_uuid()::text,');
        expect(await wiring.hashes.verify(NEW_PASSWORD, String(passwordWrite.parameters[0]))).toBe(true);
    });

    test("signs the user out on every device", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await wiring.signedInClient(ADA, PASSWORD);

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.set(1, NEW_PASSWORD);

        expect(storedSessionsOfAda(wiring)).toEqual([]);
        expect((await laptop.send("GET", "/me")).response.status).toBe(401);
    });

    test("leaves a never-verified address unverified, since no mailbox was proved, and verifies no password", async () =>
    {
        const wiring = await wiringWithAda({ isVerified: false });

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.set(1, NEW_PASSWORD);

        expect(passwordWriteOf(wiring).text).not.toContain("email_verified_at");
        expect(wiring.hashes.verificationCount).toBe(0);
    });

    test("dispatches PasswordChangedEvent with the reason `set`, and no EmailVerifiedEvent", async () =>
    {
        const wiring = await wiringWithAda({ isVerified: false });

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.set(1, NEW_PASSWORD);

        expect(wiring.events.onlyEventOf(PasswordChangedEvent).reason).toBe(PasswordChangeReason.Set);
        expect(passwordEventsHeard(wiring)).toEqual(["PasswordChangedEvent"]);
    });

    test("with { invalidateSessions: false }, leaves the stamp as it was, and the session goes on", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await wiring.signedInClient(ADA, PASSWORD);

        AuthStatementAnswers.passwordWritten(wiring.database, TestUsersTable.STORED_STAMP);
        await Passwords.set(1, NEW_PASSWORD, { invalidateSessions: false });

        expect(passwordWriteOf(wiring).text).not.toContain('"sessions_invalidated_stamp" = ');
        expect((await laptop.send("GET", "/me")).response.status).toBe(200);
        expect(wiring.events.onlyEventOf(PasswordChangedEvent).endedSessions).toBe(false);
    });

    test("deletes the user's reset links and magic links in the transaction that writes the hash, so a first-password link already mailed stops working", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false, isVerified: false });

        await Passwords.sendFirstPasswordLink(1);

        const startIndex = wiring.database.statements().length;

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.set(1, NEW_PASSWORD);

        const setStatements = statementTextsSince(wiring, startIndex);
        const hashWriteIndex = setStatements.findIndex((statementText) => statementText.startsWith('update "users" set "password_hash"'));

        expect(setStatements.slice(hashWriteIndex + 1, hashWriteIndex + 3)).toEqual([
            'delete from "reset_tokens" where "reset_tokens"."user_id" = $1',
            'delete from "magic_login_links" where "magic_login_links"."user_id" = $1',
        ]);
        expect(setStatements.indexOf("commit")).toBeGreaterThan(hashWriteIndex + 2);
    });

    test("for an id no live row has, it throws UserNotFoundError, and writes and dispatches nothing", async () =>
    {
        const wiring = await wiringWithAda();

        await FailureCapture.rejection(async () => await Passwords.set(99, NEW_PASSWORD), UserNotFoundError);

        expect(writesToUsersTable(wiring)).toBe(0);
        expect(wiring.events.eventsOf(PasswordChangedEvent)).toEqual([]);
    });

    test.each(UNUSABLE_PASSWORDS)("a new password that cannot be one (%s) is refused with UnusablePasswordError before any query, and its message holds no password", async (_label, password) =>
    {
        const wiring = await wiringWithAda();

        const refusal = await FailureCapture.rejection(async () => await Passwords.set(1, password as string), UnusablePasswordError);

        expect(refusal.call).toBe("Passwords.set()");
        expect(refusal.message).not.toContain("pass\uD800word");
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.hashes.hashCount).toBe(0);
    });

    test.each([
        ["a very long password", "x".repeat(4_096), "x".repeat(4_096), true],
        ["a space at each end, which is kept", " spaced out ", " spaced out ", true],
        ["a space at each end, against the password without them", " spaced out ", "spaced out", false],
        ["a composed e-acute, against the decomposed one", "caf\u00e9 au lait", "cafe\u0301 au lait", true],
        ["a full-width letter, against the plain one", "\uFF21da's password", "Ada's password", true],
    ] as const)("%s: the hash Passwords.set() writes verifies the password typed again: %p", async (_label, setPassword, typedAgain, verifies) =>
    {
        const wiring = await wiringWithAda();

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await Passwords.set(1, setPassword);

        expect(await wiring.hashes.verify(typedAgain, String(passwordWriteOf(wiring).parameters[0]))).toBe(verifies);
    });
});

describe("Passwords.verify()", () =>
{
    test.each([
        ["the user's password", 1, PASSWORD, true],
        ["a wrong password", 1, "not the password", false],
        ["a user who does not exist", 99, PASSWORD, false],
        ["an id the key cannot hold", "ada", PASSWORD, false],
        ["the user's password with a lone surrogate added", 1, `${PASSWORD}\uD800`, false],
    ] as const)("%s answers %p after exactly one hash verification", async (_label, userId, password, expectedAnswer) =>
    {
        const wiring = await wiringWithAda();

        expect(await Passwords.verify(userId as AuthUserId, password)).toBe(expectedAnswer);
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("an account with no password answers false after exactly one hash verification", async () =>
    {
        const wiring = await wiringWithAda({ hasPassword: false });

        expect(await Passwords.verify(1, PASSWORD)).toBe(false);
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("a stored hash that cannot be read answers false after exactly one hash verification", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ passwordHash: "not a hash at all" })]);
        wiring.hashes.resetCounts();

        expect(await Passwords.verify(1, PASSWORD)).toBe(false);
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("is a read, so it runs inside a database transaction", async () =>
    {
        const wiring = await wiringWithAda();

        expect(await wiring.database.manager.connection().transaction(async () => await Passwords.verify(1, PASSWORD))).toBe(true);
    });
});

describe("Passwords.reset() and Passwords.set() inside a database transaction", () =>
{
    test.each([
        ["Passwords.reset()", async () => await Passwords.reset({ token: "A".repeat(43), password: NEW_PASSWORD })],
        ["Passwords.set()", async () => await Passwords.set(1, NEW_PASSWORD)],
    ] as const)("%s is refused with AuthInTransactionError before any hash is made, and writes no password", async (call, callInsideTransaction) =>
    {
        const wiring = await wiringWithAda();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.database.manager.connection().transaction(callInsideTransaction),
            AuthInTransactionError
        );

        expect([refusal.call, refusal.refusal]).toEqual([call, AuthTransactionRefusal.InsideTransaction]);
        expect(wiring.hashes.hashCount).toBe(0);
        expect(writesToUsersTable(wiring)).toBe(0);
    });
});
