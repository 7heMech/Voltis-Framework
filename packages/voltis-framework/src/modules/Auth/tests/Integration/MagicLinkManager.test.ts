import { describe, expect, test } from "bun:test";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthTransactionRefusal } from "@voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { AuthInTransactionError } from "@voltis/modules/Auth/Errors/AuthInTransactionError";
import { AuthMailNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { SignInFailedEvent } from "@voltis/modules/Auth/Events/SignInFailedEvent";
import { UserSignedInEvent } from "@voltis/modules/Auth/Events/UserSignedInEvent";
import { InvalidMagicLinkException } from "@voltis/modules/Auth/Exceptions/InvalidMagicLinkException";
import { SendAuthMailJob } from "@voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthStatementAnswers } from "@voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "@voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * `MagicLinkManager`, behind the `MagicLinks` facade, and the sign-in
 * its links make through `context.auth.authenticateWithMagicLink()`,
 * wired as a booted app wires them. A magic link signs a person in from
 * their mailbox alone, so it must be sent only to an address that was
 * proved, answer every request alike so nobody learns which addresses
 * have accounts, work once, and change nothing about the account but
 * who the session belongs to.
 *
 * The cases pin what `send()` sends and when it sends nothing, the
 * refusals made before any address is looked up, the sign-in a link
 * that works makes (a new session id, its method, the stamp read under
 * the lock), the one 422 every link that signs nobody in gets with the
 * event that says why, and a call inside a transaction. The fake
 * database evaluates no condition of the DELETE … RETURNING that uses a
 * link, so a case scripts the row Postgres finds, and the live tier
 * shows one link used by two requests at once.
 */

const PASSWORD = "correct horse battery staple";

const ADA = "ada@example.test";

const FRANK = "frank@example.test";

const MINUTE_MS = 60_000;

/** The stamp a case gives the user's row as the lock reads it, apart from the one the fake holds. */
const STAMP_READ_UNDER_THE_LOCK = "7c1d9e40-5a2b-4f3c-8d6e-1a0b9c8d7e6f";

/** A token of the right shape, which a case holds a link for by hand. */
const HELD_TOKEN = "B".repeat(43);

AuthTestWiring.installIsolation();

/** Answers who the request is signed in as, behind the auth group. */
function showSignedInUser(context: RouteContext): HttpResponse
{
    return context.response.json({ id: String(TestUsersTable.rowOf(context.user).id) });
}

/** Asks for a magic link for the posted address, as an app's "email me a link" route does. */
async function sendMagicLinkToPostedAddress(context: RouteContext): Promise<HttpResponse>
{
    const body = await context.request.json<{ email: unknown }>();

    await MagicLinks.send(body.email as string);

    return context.response.noContent();
}

/** Signs in with the posted token, as the page a magic link opens posts it. */
async function signInWithPostedToken(context: RouteContext): Promise<HttpResponse>
{
    const body = await context.request.json<{ token: unknown }>();
    const user = await context.auth.authenticateWithMagicLink(body.token as string);

    return context.response.json({ id: String(TestUsersTable.rowOf(user).id), method: context.auth.signInMethod });
}

/**
 * A wiring whose fake database holds Ada, id 1, verified unless a case
 * says otherwise, and Frank, id 2, never verified, each with a hash of
 * `PASSWORD`, and the routes the cases send requests to.
 */
async function wiringWithAdaAndFrank(ada: { readonly isVerified?: boolean } = {}, options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);
    const passwordHash = await wiring.hashes.make(PASSWORD);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: 1, email: ADA, passwordHash: passwordHash, emailVerifiedAt: ada.isVerified === false ? null : TestUsersTable.STORED_AT }),
        TestUsersTable.heldRow({ id: 2, email: FRANK, firstName: "Frank", passwordHash: passwordHash, emailVerifiedAt: null }),
    ]);
    wiring.signInRoute();
    wiring.authRoute("GET", "/me", showSignedInUser);
    wiring.webRoute("POST", "/magic/send", sendMagicLinkToPostedAddress);
    wiring.webRoute("POST", "/magic/use", signInWithPostedToken);
    wiring.hashes.resetCounts();

    return wiring;
}

/** Sends Ada a magic link inside the call, and answers the token her email carried. */
async function mailedMagicToken(wiring: AuthTestWiring): Promise<string>
{
    await MagicLinks.send(ADA);

    const token = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA).token;

    if (token === null)
    {
        throw new Error("Ada's magic link email carried no token.");
    }

    return token;
}

/** A guest client that has its session and CSRF token already, as a visitor who opened the link's page has. */
async function arrivingVisitor(wiring: AuthTestWiring): Promise<SignedInClient>
{
    const visitor = wiring.client();

    await visitor.fetchCsrfToken();

    return visitor;
}

/** The magic links the INSERTs put in the links table, by the user they were made for. */
function magicLinksMadeFor(wiring: AuthTestWiring): readonly unknown[]
{
    return wiring.database.insertedRowsSoFar()
        .filter((inserted) => inserted.tableName === "magic_login_links")
        .map((inserted) => inserted.cells.get("user_id"));
}

/** The three requests that must answer as the one that sent a link did: none says whether an address has a verified account. */
const ADDRESSES_ANSWERED_ALIKE: readonly (readonly [string, string])[] = [
    ["an address that is not verified", FRANK],
    ["an address with no account", "nobody@example.test"],
    ["the user's address, asked for again within the two minutes", ADA],
];

describe("MagicLinks.send()", () =>
{
    test("for a verified address, is answered 204 and mails one link to the magic link page on app.url, which lasts five minutes", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();

        const answered = await wiring.client().send("POST", "/magic/send", { json: { email: ADA } });
        const magicMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA);

        expect(answered.response.status).toBe(204);
        expect(magicMail.kind).toBe("magic-link");
        expect(magicMail.link).toStartWith(`${AuthTestWiring.APPLICATION_URL}/sign-in/link?token=`);
        expect(magicMail.expiresAtMs).toBe(AuthTestWiring.FROZEN_AT.toEpochMilliseconds() + 5 * MINUTE_MS);
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test.each(ADDRESSES_ANSWERED_ALIKE)("%s is answered as the request that sent a link was, word for word", async (_label, emailAddress) =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const client = wiring.client();
        const firstAnswer = await client.send("POST", "/magic/send", { json: { email: ADA } });
        const answer = await client.send("POST", "/magic/send", { json: { email: emailAddress } });

        expect(answer.response.status).toBe(firstAnswer.response.status);
        expect(await answer.response.text()).toBe(await firstAnswer.response.text());
    });

    test.each(ADDRESSES_ANSWERED_ALIKE)("%s sends no email and stores no link", async (_label, emailAddress) =>
    {
        const wiring = await wiringWithAdaAndFrank();

        await MagicLinks.send(ADA);
        await MagicLinks.send(emailAddress);

        expect(wiring.mailDriver.sentMails).toHaveLength(1);
        expect(magicLinksMadeFor(wiring)).toEqual([1]);
    });

    test("an email the mailer could not send is answered as every address is, and the link made for it is deleted", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();

        wiring.mailDriver.failNextSendWith(new Error("The mail server refused the message on purpose."));

        expect(await MagicLinks.send(ADA)).toBeUndefined();

        const [madeLink] = wiring.database.insertedRowsSoFar().filter((inserted) => inserted.tableName === "magic_login_links");

        expect(wiring.database.statementsContaining('delete from "magic_login_links" where "magic_login_links"."id" = $1').map((statement) => statement.parameters))
            .toEqual([[madeLink?.cells.get("id")]]);
    });

    test("queued, an address that is not verified pushes no job, so a worker makes no link for it", async () =>
    {
        const wiring = await wiringWithAdaAndFrank({}, { auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } } });

        await MagicLinks.send(FRANK);
        await MagicLinks.send(ADA);

        expect(wiring.jobs.pushes.map((push) => [push.jobClass, push.payload])).toEqual([
            [SendAuthMailJob, { kind: AuthMailKind.MagicLink, userId: 1 }],
        ]);
    });

    test.each([
        ["text that is no address", "not an address"],
        ["a non-ASCII character", "ad\u00e4@example.test"],
        ["a control character", "ada\x07@example.test"],
        ["a lone surrogate", "ada\uD800@example.test"],
        ["the empty string", ""],
        ["a number", 42],
        ["null", null],
        ["an object", { $ne: "" }],
    ] as const)("a value that is no address (%s) resolves with nothing, and runs no query", async (_label, candidate) =>
    {
        const wiring = await wiringWithAdaAndFrank();

        expect(await MagicLinks.send(candidate as string)).toBeUndefined();
        expect(wiring.database.statements()).toEqual([]);
    });

    test.each([
        ["an address with an account", ADA],
        ["an address with none", "nobody@example.test"],
    ] as const)("with no mail class named for the magic link email, %s is refused with AuthMailNotConfiguredError before any query", async (_label, emailAddress) =>
    {
        const wiring = await wiringWithAdaAndFrank({}, { mailClasses: AuthTestWiring.mailClassesWithout("magicLink") });

        const refusal = await FailureCapture.rejection(async () => await MagicLinks.send(emailAddress), AuthMailNotConfiguredError);

        expect(refusal.declarationKey).toBe("magicLink");
        expect(wiring.database.statements()).toEqual([]);
    });

    test.each([
        ["an address with an account", ADA],
        ["an address with none", "nobody@example.test"],
    ] as const)("sent inside the call, %s is refused inside a database transaction, naming auth.mail.queued, before the address is looked up", async (_label, emailAddress) =>
    {
        const wiring = await wiringWithAdaAndFrank();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.database.manager.connection().transaction(async () => await MagicLinks.send(emailAddress)),
            AuthInTransactionError
        );

        expect(refusal.refusal).toBe(AuthTransactionRefusal.DirectMailInsideTransaction);
        expect(wiring.database.statementsContaining('from "users"')).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });
});

describe("context.auth.authenticateWithMagicLink() — a link that works", () =>
{
    test("signs the user in, under a new session id, recorded as a magic-link sign-in", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const token = await mailedMagicToken(wiring);
        const visitor = await arrivingVisitor(wiring);
        const [guestSession] = wiring.sessionStore.storedRecords();

        AuthStatementAnswers.magicLinkUsable(wiring.database);

        const signedIn = await visitor.send("POST", "/magic/use", { json: { token: token } });
        const sessionsOfAda = wiring.sessionStore.storedRecords().filter((record) => String(record.userId) === "1");

        expect(signedIn.response.status).toBe(200);
        expect(await signedIn.response.json()).toEqual({ id: "1", method: SignInMethod.MagicLink });
        expect(sessionsOfAda).toHaveLength(1);
        expect(sessionsOfAda[0]?.tokenHash).not.toBe(guestSession?.tokenHash);
        expect((await visitor.send("GET", "/me")).response.status).toBe(200);
    });

    test("dispatches UserSignedInEvent with the method `magic-link`", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const token = await mailedMagicToken(wiring);
        const visitor = await arrivingVisitor(wiring);

        AuthStatementAnswers.magicLinkUsable(wiring.database);
        await visitor.send("POST", "/magic/use", { json: { token: token } });

        const signedIn = wiring.events.onlyEventOf(UserSignedInEvent);

        expect([signedIn.userId, signedIn.method]).toEqual([1, SignInMethod.MagicLink]);
    });

    test("changes nothing else about the account: nothing is written to the users table, and the user's other session goes on", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const elsewhere = await wiring.signedInClient(ADA, PASSWORD);
        const token = await mailedMagicToken(wiring);

        AuthStatementAnswers.magicLinkUsable(wiring.database);
        await (await arrivingVisitor(wiring)).send("POST", "/magic/use", { json: { token: token } });

        expect(wiring.database.statementsContaining('update "users"')).toEqual([]);
        expect(wiring.sessionStore.callsOf("deleteForUser")).toBe(0);
        expect((await elsewhere.send("GET", "/me")).response.status).toBe(200);
    });

    test("the session is established under the stamp read with the user's row under the lock, not one read later", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const token = await mailedMagicToken(wiring);
        const visitor = await arrivingVisitor(wiring);

        wiring.database.reshapeAnswerToNextStatementContaining("for update", (answer) => ({
            ...answer,
            rows: answer.rows.map((row) => Object.fromEntries(
                Object.entries(row).map(([alias, cell]) => [alias, cell === TestUsersTable.STORED_STAMP ? STAMP_READ_UNDER_THE_LOCK : cell])
            ) as DatabaseRow),
        }));
        AuthStatementAnswers.magicLinkUsable(wiring.database);
        await visitor.send("POST", "/magic/use", { json: { token: token } });

        const [sessionOfAda] = wiring.sessionStore.storedRecords().filter((record) => String(record.userId) === "1");

        expect(sessionOfAda?.values[SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]).toBe(STAMP_READ_UNDER_THE_LOCK);
    });
});

describe("context.auth.authenticateWithMagicLink() — a link that signs nobody in", () =>
{
    test("a link already used once, which the DELETE … RETURNING no longer finds, is answered 422 on the token field with the one message", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const token = await mailedMagicToken(wiring);

        AuthStatementAnswers.magicLinkUsable(wiring.database);
        await (await arrivingVisitor(wiring)).send("POST", "/magic/use", { json: { token: token } });

        const usedAgain = await (await arrivingVisitor(wiring)).send("POST", "/magic/use", { json: { token: token } });

        expect(usedAgain.response.status).toBe(422);
        expect((await usedAgain.response.json() as { errors: unknown }).errors).toEqual({ token: [InvalidMagicLinkException.MESSAGE] });
        expect(usedAgain.context.auth.user).toBeNull();
    });

    test("dispatches SignInFailedEvent with no address, the link's user and the reason `magic-link-unusable`", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const token = await mailedMagicToken(wiring);

        await (await arrivingVisitor(wiring)).send("POST", "/magic/use", { json: { token: token } });

        const signInFailed = wiring.events.onlyEventOf(SignInFailedEvent);

        expect([signInFailed.emailAddress, signInFailed.userId, signInFailed.reason]).toEqual([null, 1, SignInFailureReason.MagicLinkUnusable]);
    });

    test("a token no link has dispatches SignInFailedEvent with neither an address nor a user", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();

        await (await arrivingVisitor(wiring)).send("POST", "/magic/use", { json: { token: "A".repeat(43) } });

        const signInFailed = wiring.events.onlyEventOf(SignInFailedEvent);

        expect([signInFailed.emailAddress, signInFailed.userId, signInFailed.reason]).toEqual([null, null, SignInFailureReason.MagicLinkUnusable]);
    });

    test("a link whose address was since marked unverified is refused with the same 422, signs nobody in, and the event says why", async () =>
    {
        const wiring = await wiringWithAdaAndFrank({ isVerified: false });

        wiring.database.hold("magic_login_links", [{ id: "held-link-row", user_id: 1, email: ADA, token_hash: Hasher.sha512(HELD_TOKEN) }]);
        AuthStatementAnswers.magicLinkUsable(wiring.database);

        const refused = await (await arrivingVisitor(wiring)).send("POST", "/magic/use", { json: { token: HELD_TOKEN } });
        const signInFailed = wiring.events.onlyEventOf(SignInFailedEvent);

        expect(refused.response.status).toBe(422);
        expect((await refused.response.json() as { errors: unknown }).errors).toEqual({ token: [InvalidMagicLinkException.MESSAGE] });
        expect([signInFailed.userId, signInFailed.reason]).toEqual([1, SignInFailureReason.MagicLinkUnverifiedAddress]);
        expect(refused.context.auth.user).toBeNull();
    });

    test("a user deleted between the use of the link and the read of their row is a failed sign-in, answered with the same 422", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const token = await mailedMagicToken(wiring);

        AuthStatementAnswers.magicLinkUsable(wiring.database);
        // The read of the user's row that follows the link's use finds no row.
        wiring.database.answerNoRowsToNextStatementContaining('"users"."first_name" as');

        const refused = await (await arrivingVisitor(wiring)).send("POST", "/magic/use", { json: { token: token } });

        expect(refused.response.status).toBe(422);
        expect(wiring.events.onlyEventOf(SignInFailedEvent).reason).toBe(SignInFailureReason.MagicLinkUnusable);
        expect(wiring.sessionStore.storedRecords().filter((record) => record.userId !== null)).toEqual([]);
    });

    test.each([
        ["one character short", "A".repeat(42)],
        ["one character over", "A".repeat(44)],
        ["a character outside its alphabet", `${"A".repeat(42)}+`],
        ["the empty string", ""],
        ["a number", 42],
        ["null", null],
        ["an object", { $ne: "" }],
    ] as const)("a token that cannot be one (%s) is answered with the same 422, and no link is looked up", async (_label, candidate) =>
    {
        const wiring = await wiringWithAdaAndFrank();

        const refused = await (await arrivingVisitor(wiring)).send("POST", "/magic/use", { json: { token: candidate } });

        expect(refused.response.status).toBe(422);
        expect((await refused.response.json() as { errors: unknown }).errors).toEqual({ token: [InvalidMagicLinkException.MESSAGE] });
        expect(wiring.database.statementsContaining("magic_login_links")).toEqual([]);
    });

    test("inside a database transaction, it is refused with AuthInTransactionError, and the link is left unused", async () =>
    {
        const wiring = await wiringWithAdaAndFrank();
        const refusals: unknown[] = [];

        async function signInInsideTransaction(context: RouteContext): Promise<HttpResponse>
        {
            const body = await context.request.json<{ token: string }>();

            try
            {
                await wiring.database.manager.connection().transaction(async () => await context.auth.authenticateWithMagicLink(body.token));
            }
            catch (refusal)
            {
                refusals.push(refusal);
            }

            return context.response.noContent();
        }

        // Registered before the first link is built, which compiles the routes.
        wiring.webRoute("POST", "/magic/use-in-transaction", signInInsideTransaction);

        const token = await mailedMagicToken(wiring);
        const startIndex = wiring.database.statements().length;

        await (await arrivingVisitor(wiring)).send("POST", "/magic/use-in-transaction", { json: { token: token } });

        expect(refusals[0]).toBeInstanceOf(AuthInTransactionError);
        expect((refusals[0] as AuthInTransactionError).refusal).toBe(AuthTransactionRefusal.InsideTransaction);
        expect(wiring.database.statements().slice(startIndex).filter((statement) => statement.text.includes("magic_login_links"))).toEqual([]);
    });
});
