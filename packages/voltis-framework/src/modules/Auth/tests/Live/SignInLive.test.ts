import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Auth } from "@voltis/modules/Auth/Auth";
import { SignOutReason } from "@voltis/modules/Auth/Enums/SignOutReason";
import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { CsrfTokenNames } from "@voltis/modules/Session/Csrf/CsrfTokenNames";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { Application } from "@voltis/modules/System/Application";
import { RequestGates } from "@voltis/modules/Testing/Internal/Async/RequestGates";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { BootedAuthLiveApp, RecordedAuthEvent } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore, AuthLiveTable } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { ReceivedAuthMails } from "@voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { SignInProbeApp } from "@voltis/modules/Testing/Internal/Auth/SignInProbeApp";
import type { SignInProbeWhoAmI } from "@voltis/modules/Testing/Internal/Auth/SignInProbeApp";
import { SignInProbeGates } from "@voltis/modules/Testing/Internal/Auth/SignInProbeGates";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import type { AnswerWithoutRequestId, SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * Signing up, in and out over a real socket, against Postgres. The
 * default suite pins the same rules over the fake database; this file
 * holds them to what a browser and the database really see: the cookie
 * the answer sets, the session rows Postgres stores and deletes, and
 * the sessions-invalidated stamp Postgres makes. It covers a new
 * session ID and CSRF token at every change of user, and a new session
 * ID at a change of password or of address, failed sign-ins answered
 * alike and costing alike, a sign-out and a change of password ending
 * sessions, the routes that need a user or a verified address, deleted
 * and retired users at their session's next request, and the reason a
 * sign-out is reported with, over a real socket: signed-out,
 * replaced-by-sign-in and user-gone here, beside a session a revocation
 * already ended, which reports none. The fourth reason,
 * session-out-of-date, is pinned by `SessionRacesLive.test.ts`, whose
 * sign-in racing a password reset is the race that reaches it.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_sign_in" });
const store = new AuthLiveStore(harness);

const PASSWORD = "correct horse battery staple";
const NEW_PASSWORD = "saddle lantern quarry violet";
const NEW_ADDRESS = "ada.new@example.test";
const WRONG_PASSWORD = "not the password at all";

/** How long the case that times failed sign-ins may take. */
const TIMING_CASE_TIMEOUT_MS = 30_000;

/** The auth live app with the sign-in probe's routes, served on a socket, with its tables installed. */
async function servedApp(applicationName: string, mailer: SmtpMailerConfig | null = null): Promise<BootedAuthLiveApp>
{
    return await SignInProbeApp.serve(harness, applicationName, mailer);
}

/** Who the app takes `client`'s session to be. */
async function whoAmI(client: SignedInLiveClient): Promise<SignInProbeWhoAmI>
{
    return await SignInProbeApp.whoAmI(client);
}

/**
 * A user made in the booted app with the `Auth` facade, with this
 * file's password unless `password` says otherwise, and their id as
 * text.
 */
async function createdUser(emailAddress: string, options: { readonly password?: string | null; readonly emailVerified?: boolean } = {}): Promise<string>
{
    return String(await AuthLiveApp.createUser({
        email: emailAddress,
        password: options.password === undefined ? PASSWORD : options.password,
        emailVerified: options.emailVerified ?? false,
    }));
}

/**
 * How a sign-in with a wrong password for Ada's account is answered,
 * without its request's id: the answer every failed sign-in must
 * match, so a visitor cannot tell why theirs failed.
 */
async function wrongPasswordAnswer(application: Application): Promise<AnswerWithoutRequestId>
{
    return SessionLiveApp.withoutRequestId(await SignedInLiveClient.attemptSignIn(application, { email: "ada@example.test", password: WRONG_PASSWORD }));
}

/** The one session row Postgres holds for `userId`: its id, and the sessions-invalidated stamp its payload holds. */
async function onlySessionRowOf(userId: string): Promise<{ readonly id: string; readonly heldStamp: string }>
{
    const sessionRows = await store.rowsOfUser(AuthLiveTable.Sessions, userId);
    const [sessionRow] = sessionRows;

    if (sessionRows.length !== 1 || sessionRow === undefined)
    {
        throw new Error(`User ${userId} has ${sessionRows.length} session rows, not one.`);
    }

    const payload = sessionRow["payload"] as Readonly<Record<string, unknown>>;

    return { id: String(sessionRow["id"]), heldStamp: String(payload[SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]) };
}

/** The auth events named `eventName` that `eventsFile` holds after its first `skipped` events. */
function eventsNamed(eventsFile: string, eventName: string, skipped: number = 0): readonly RecordedAuthEvent[]
{
    return AuthLiveApp.eventsIn(eventsFile).slice(skipped).filter((event) => event.name === eventName);
}

/** Each `UserSignedOutEvent` written after the first `skipped` events, as its user's id and its reason. */
function signOutsSince(eventsFile: string, skipped: number): readonly (readonly unknown[])[]
{
    return eventsNamed(eventsFile, "UserSignedOutEvent", skipped).map((event) => [String(event.fields["userId"]), event.fields["reason"]]);
}

/** The median of `timingsMs`. */
function medianOf(timingsMs: readonly number[]): number
{
    const sorted = timingsMs.toSorted((first, second) => first - second);

    return sorted[Math.floor(sorted.length / 2)] as number;
}

/**
 * A change of the session's user, or of the signed-in user's password
 * or address, made over a socket from the state `prepare()` leaves the
 * browser in.
 */
type SessionChange = {
    readonly label: string;
    readonly applicationName: string;
    readonly status: number;

    /**
     * Brings the browser to the moment before the change: a guest
     * holding a session and a CSRF token, or a signed-in user. Answers
     * the browser and the request that makes the change.
     */
    readonly prepare: (application: Application, mailServer: LocalSmtpServer) => Promise<{
        readonly client: SignedInLiveClient;
        readonly change: () => Promise<SessionLiveAnswer>;
    }>;
};

/** Each change of the session's user a request can make, each of which must give the session a new ID and a new CSRF token. */
const CHANGES_OF_USER: readonly SessionChange[] = [
    {
        label: "a sign-up",
        applicationName: "voltis-live-sign-in-new-id-sign-up",
        status: 201,
        prepare: async (application) =>
        {
            const client = new SignedInLiveClient(application);

            await client.fetchCsrfToken();

            return {
                client: client,
                change: async () => await client.send("POST", "/sign-up", { json: { email: "ada@example.test", password: PASSWORD, firstName: "Ada" } }),
            };
        },
    },
    {
        label: "a sign-in with a password",
        applicationName: "voltis-live-sign-in-new-id-password",
        status: 200,
        prepare: async (application) =>
        {
            const client = new SignedInLiveClient(application);

            await createdUser("ada@example.test");
            await client.fetchCsrfToken();

            return {
                client: client,
                change: async () => await client.send("POST", "/sign-in", { json: { email: "ada@example.test", password: PASSWORD } }),
            };
        },
    },
    {
        label: "a sign-in with a magic link",
        applicationName: "voltis-live-sign-in-new-id-magic-link",
        status: 200,
        prepare: async (application, mailServer) =>
        {
            const client = new SignedInLiveClient(application);

            await createdUser("ada@example.test", { emailVerified: true });
            await new SignedInLiveClient(application).send("POST", "/magic-link/send", { json: { email: "ada@example.test" } });

            const magicLinkMail = await ReceivedAuthMails.waitForNextSentTo(mailServer, "ada@example.test");

            await client.fetchCsrfToken();

            return {
                client: client,
                change: async () => await client.send("POST", "/magic-link/use", { json: { token: ReceivedAuthMails.tokenOf(magicLinkMail) } }),
            };
        },
    },
    {
        label: "starting to act as another user",
        applicationName: "voltis-live-sign-in-new-id-impersonation",
        status: 204,
        prepare: async (application) =>
        {
            await createdUser("admin@example.test");

            const adaId = await createdUser("ada@example.test");
            const client = await SignedInLiveClient.signedIn(application, "admin@example.test", PASSWORD);

            return {
                client: client,
                change: async () => await client.send("POST", "/impersonation/start", { json: { userId: Number(adaId) } }),
            };
        },
    },
];

/**
 * Each change a signed-in user makes to their own account that keeps
 * them signed in on the session that made it, and must give that
 * session a new ID, as a change of user does, so a copy of the cookie
 * from before it opens nothing afterwards.
 */
const CHANGES_OF_SIGNED_IN_SESSION: readonly SessionChange[] = [
    {
        label: "a change of password",
        applicationName: "voltis-live-sign-in-new-id-password-change",
        status: 204,
        prepare: async (application) =>
        {
            const { client } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

            return {
                client: client,
                change: async () => await client.send("POST", "/password/change", { json: { currentPassword: PASSWORD, password: NEW_PASSWORD } }),
            };
        },
    },
    {
        label: "a confirmation of a new address",
        applicationName: "voltis-live-sign-in-new-id-email-change",
        status: 200,
        prepare: async (application, mailServer) =>
        {
            const { client } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

            await client.send("POST", "/email-change/request", { json: { email: NEW_ADDRESS, currentPassword: PASSWORD } });

            const codeMail = await ReceivedAuthMails.waitForNextSentTo(mailServer, NEW_ADDRESS);

            return {
                client: client,
                change: async () => await client.send("POST", "/email-change/confirm", { json: { code: ReceivedAuthMails.codeOf(codeMail) } }),
            };
        },
    },
];

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

// Registered in this order: a request held at a gate is let go first, so
// its app can shut down, and the mail server stops once every app has.
RequestGates.installTeardown();
LiveApp.installTeardown();
LocalSmtpServer.installTeardown();

describe("signing up over a socket", () =>
{
    liveTest("stores the user and a session for them in Postgres, and the session holds the sessions-invalidated stamp Postgres made for the user's row", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-sign-up");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const [storedUser] = await store.rowsOfUser(AuthLiveTable.Users, userId);
        const sessionRow = await onlySessionRowOf(userId);

        expect((await whoAmI(client)).email).toBe("ada@example.test");
        expect(storedUser?.["password_hash"]).toEqual(expect.stringMatching(/^\$argon2id\$/u));
        expect(storedUser?.["sessions_invalidated_stamp"]).toEqual(expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u));
        expect(sessionRow.heldStamp).toBe(String(storedUser?.["sessions_invalidated_stamp"]));
    });

    liveTest("the user it hands back holds neither the password hash nor the sessions-invalidated stamp, though the row Postgres stored has both", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-user-shown");
        const client = new SignedInLiveClient(application);
        const answer = await client.send("POST", "/sign-up-showing-user", { json: { email: "ada@example.test", password: PASSWORD, firstName: "Ada" } });
        const shown = JSON.parse(answer.body) as { createdUser: Record<string, unknown>; signedInUser: Record<string, unknown> };
        const [storedUser] = await store.rowsOfUser(AuthLiveTable.Users, String(shown.createdUser["id"]));
        const shownColumns = ["createdAt", "deletedAt", "email", "emailVerifiedAt", "firstName", "id", "lastName", "updatedAt"];

        expect(answer.status).toBe(201);
        expect(Object.keys(shown.createdUser).toSorted()).toEqual(shownColumns);
        expect(Object.keys(shown.signedInUser).toSorted()).toEqual(shownColumns);
        expect(answer.body).not.toContain(String(storedUser?.["password_hash"]));
        expect(answer.body).not.toContain(String(storedUser?.["sessions_invalidated_stamp"]));
    });

    liveTest("dispatches UserCreatedEvent for the user Postgres made, then UserSignedInEvent as a direct sign-in naming the session row Postgres stored", async () =>
    {
        const { app, application } = await servedApp("voltis-live-sign-in-sign-up-events");
        const { userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const sessionRow = await onlySessionRowOf(userId);

        expect(AuthLiveApp.eventsIn(app.eventsFile).map((event) => [event.name, event.fields])).toEqual([
            ["UserCreatedEvent", expect.objectContaining({ userId: Number(userId), hasPassword: true, isEmailVerified: false })],
            ["UserSignedInEvent", expect.objectContaining({ userId: Number(userId), method: "direct", sessionId: sessionRow.id })],
        ]);
    });
});

describe("every change of the session's user gives it a new session ID and a new CSRF token, and a change of password or of address a new session ID", () =>
{
    liveTest.each([...CHANGES_OF_USER])("$label: the cookie from before signs nobody in afterwards, and the token from before is refused", async ({ applicationName, status, prepare }) =>
    {
        const mailServer = await LocalSmtpServer.start();
        const { application } = await servedApp(applicationName, mailServer.mailerConfig());
        const { client, change } = await prepare(application, mailServer);
        const cookieBefore = client.cookie;
        const csrfTokenBefore = client.csrfToken;
        const changed = await change();
        const refusedWrite = await client.send("POST", "/accepts-writes", { headers: { [CsrfTokenNames.HEADER_NAME]: String(csrfTokenBefore) } });
        const acceptedWrite = await client.send("POST", "/accepts-writes");

        expect([cookieBefore === null, csrfTokenBefore === null]).toEqual([false, false]);
        expect(changed.status).toBe(status);
        expect(client.cookie).not.toBe(cookieBefore);
        expect(await SignInProbeApp.whoCarries(application, cookieBefore)).toMatchObject({
            userId: null,
            isAuthenticated: false,
            isImpersonating: false,
            impersonatorEmail: null,
        });
        expect([refusedWrite.status, SessionLiveApp.errorCodeOf(refusedWrite)]).toEqual([403, "csrf_token_mismatch"]);
        expect(acceptedWrite.status).toBe(204);
    });

    liveTest.each([...CHANGES_OF_SIGNED_IN_SESSION])("$label: the cookie from before signs nobody in afterwards, and the browser that made it stays signed in under its new cookie", async ({ applicationName, status, prepare }) =>
    {
        const mailServer = await LocalSmtpServer.start();
        const { application } = await servedApp(applicationName, mailServer.mailerConfig());
        const { client, change } = await prepare(application, mailServer);
        const cookieBefore = client.cookie;
        const changed = await change();

        expect(cookieBefore).not.toBeNull();
        expect(changed.status).toBe(status);
        expect(client.cookie).not.toBe(cookieBefore);
        expect(await SignInProbeApp.whoCarries(application, cookieBefore)).toMatchObject({ userId: null, isAuthenticated: false });
        expect((await whoAmI(client)).isAuthenticated).toBe(true);
    });
});

describe("a sign-in that fails", () =>
{
    liveTest("is answered alike whatever made it fail: an address nobody has, a wrong password, an account with no password and a retired account get one status and one body", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-failed-answers");

        await createdUser("ada@example.test");
        await createdUser("no-password@example.test", { password: null });
        await Auth.deleteUser(await createdUser("retired@example.test"));

        const answers: AnswerWithoutRequestId[] = [];

        for (const emailAddress of ["nobody@example.test", "ada@example.test", "no-password@example.test", "retired@example.test"])
        {
            answers.push(SessionLiveApp.withoutRequestId(await SignedInLiveClient.attemptSignIn(application, { email: emailAddress, password: WRONG_PASSWORD })));
        }

        expect(answers[0]?.status).toBe(422);
        expect((answers[0]?.body as Readonly<Record<string, unknown>> | undefined)?.["code"]).toBe("validation_failed");
        expect(answers).toEqual([answers[0], answers[0], answers[0], answers[0]] as AnswerWithoutRequestId[]);
    });

    liveTest("costs about the same whatever made it fail, timed over the socket against Postgres for each of the four kinds", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-failed-cost");

        await createdUser("ada@example.test");
        await createdUser("no-password@example.test", { password: null });
        await Auth.deleteUser(await createdUser("retired@example.test"));

        const addressByKind = new Map([
            ["an address nobody has", "nobody@example.test"],
            ["a wrong password", "ada@example.test"],
            ["an account with no password", "no-password@example.test"],
            ["a retired account", "retired@example.test"],
        ]);
        const clientByKind = new Map<string, SignedInLiveClient>();
        const timingsMsByKind = new Map<string, number[]>();

        for (const kind of addressByKind.keys())
        {
            const client = new SignedInLiveClient(application);

            await client.fetchCsrfToken();
            clientByKind.set(kind, client);
            timingsMsByKind.set(kind, []);
        }

        // The first sign-in of the boot makes the decoy hash, so it is left out.
        await SignedInLiveClient.attemptSignIn(application, { email: "warm-up@example.test", password: WRONG_PASSWORD });

        // The kinds take turns, so a moment the machine is busy slows each alike.
        for (let round = 0; round < 9; round += 1)
        {
            for (const [kind, emailAddress] of addressByKind)
            {
                const startedAt = performance.now();
                const refused = await clientByKind.get(kind)?.send("POST", "/sign-in", { json: { email: emailAddress, password: WRONG_PASSWORD } });

                timingsMsByKind.get(kind)?.push(performance.now() - startedAt);
                expect(refused?.status).toBe(422);
            }
        }

        const medianMsByKind = Object.fromEntries([...timingsMsByKind].map(([kind, timingsMs]) => [kind, medianOf(timingsMs)]));
        const medians = Object.values(medianMsByKind);

        expect(Math.max(...medians) / Math.min(...medians), JSON.stringify(medianMsByKind)).toBeLessThan(1.5);
    }, TIMING_CASE_TIMEOUT_MS);

    liveTest.each([
        { label: "an empty password", password: "" },
        { label: "a space", password: " " },
        { label: "the word null", password: "null" },
        { label: "the account's own address", password: "no-password@example.test" },
        { label: "a password of the account's own kind", password: PASSWORD },
        { label: "the password left out", password: undefined },
        { label: "a password of null", password: null },
    ])("an account with no password is signed in to by nothing: $label is answered as every failed sign-in is, and the browser stays a guest", async ({ password }) =>
    {
        const { application } = await servedApp("voltis-live-sign-in-no-password");

        await createdUser("ada@example.test");
        await createdUser("no-password@example.test", { password: null });

        const client = new SignedInLiveClient(application);
        const credentials = password === undefined ? { email: "no-password@example.test" } : { email: "no-password@example.test", password: password };
        const refused = SessionLiveApp.withoutRequestId(await client.send("POST", "/sign-in", { json: credentials }));

        expect(refused).toEqual(await wrongPasswordAnswer(application));
        expect((await whoAmI(client)).userId).toBeNull();
    });
});

describe("signing out over a socket", () =>
{
    liveTest("deletes the session's row in Postgres and expires the cookie, so the cookie replayed afterwards is a guest's", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-sign-out");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const signedInCookie = client.cookie;
        const signedOut = await client.send("POST", "/sign-out");

        expect(signedOut.status).toBe(204);
        expect(signedOut.setCookies).toEqual([expect.stringMatching(/^user_session=;.*Max-Age=0/iu)]);
        expect(await store.sessionCountOf(userId)).toBe(0);
        expect(await SignInProbeApp.whoCarries(application, signedInCookie)).toMatchObject({ userId: null, isAuthenticated: false });
    });
});

describe("a change of password over a socket", () =>
{
    liveTest("deletes the rows of the user's other sessions in Postgres, so the other browser is a guest at its next request while this one stays signed in", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-change-ends-others");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const otherBrowser = await SignedInLiveClient.signedIn(application, "ada@example.test", PASSWORD);
        const rowsBefore = await store.sessionCountOf(userId);
        const changed = await client.send("POST", "/password/change", { json: { currentPassword: PASSWORD, password: NEW_PASSWORD } });

        expect([rowsBefore, changed.status]).toEqual([2, 204]);
        expect(await store.sessionCountOf(userId)).toBe(1);
        expect((await whoAmI(otherBrowser)).userId).toBeNull();
        expect((await whoAmI(client)).userId).toBe(userId);
    });

    liveTest("writes a new sessions-invalidated stamp into the user's row, which only the session that made the change holds, so a session left behind no longer matches it", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-change-stamp");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const [userBefore] = await store.rowsOfUser(AuthLiveTable.Users, userId);

        await client.send("POST", "/password/change", { json: { currentPassword: PASSWORD, password: NEW_PASSWORD } });

        const [userAfter] = await store.rowsOfUser(AuthLiveTable.Users, userId);
        const stampBefore = userBefore?.["sessions_invalidated_stamp"];
        const stampAfter = userAfter?.["sessions_invalidated_stamp"];

        expect(stampAfter).not.toBe(stampBefore);
        expect((await onlySessionRowOf(userId)).heldStamp).toBe(String(stampAfter));
    });

    liveTest("the old password no longer signs in, and the new one does", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-change-passwords");
        const { client } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

        await client.send("POST", "/password/change", { json: { currentPassword: PASSWORD, password: NEW_PASSWORD } });

        expect((await SignedInLiveClient.attemptSignIn(application, { email: "ada@example.test", password: PASSWORD })).status).toBe(422);
        expect((await whoAmI(await SignedInLiveClient.signedIn(application, "ada@example.test", NEW_PASSWORD))).email).toBe("ada@example.test");
    });

    liveTest("with a current password that is not the user's, it is answered 422 on currentPassword and changes nothing: the stored hash and stamp stay and the other browser stays signed in", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-change-refused");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const otherBrowser = await SignedInLiveClient.signedIn(application, "ada@example.test", PASSWORD);
        const [storedBefore] = await store.rowsOfUser(AuthLiveTable.Users, userId);
        const refused = await client.send("POST", "/password/change", { json: { currentPassword: WRONG_PASSWORD, password: NEW_PASSWORD } });
        const [storedAfter] = await store.rowsOfUser(AuthLiveTable.Users, userId);

        expect(refused.status).toBe(422);
        expect(Object.keys((JSON.parse(refused.body) as { errors: Record<string, unknown> }).errors)).toEqual(["currentPassword"]);
        expect([storedAfter?.["password_hash"], storedAfter?.["sessions_invalidated_stamp"]])
            .toEqual([storedBefore?.["password_hash"], storedBefore?.["sessions_invalidated_stamp"]]);
        expect((await whoAmI(otherBrowser)).userId).toBe(userId);
    });
});

describe("routes that need a signed-in user or a verified address", () =>
{
    liveTest("a guest holding a session and its CSRF token is answered 401 by every route in the auth group", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-guest-refused");
        const guest = new SignedInLiveClient(application);
        const routes = [
            ["GET", "/account"],
            ["GET", "/verified-only"],
            ["POST", "/sign-out"],
            ["POST", "/password/change"],
            ["POST", "/email-change/request"],
            ["POST", "/email-change/confirm"],
            ["POST", "/impersonation/start"],
        ] as const;
        const answerByRoute: Record<string, readonly unknown[]> = {};

        await guest.fetchCsrfToken();

        for (const [method, path] of routes)
        {
            const refused = await guest.send(method, path, method === "GET" ? {} : { json: {} });

            answerByRoute[`${method} ${path}`] = [refused.status, SessionLiveApp.errorCodeOf(refused)];
        }

        expect(answerByRoute).toEqual(Object.fromEntries(routes.map(([method, path]) => [`${method} ${path}`, [401, "unauthorised"]])));
    });

    liveTest("a user whose address is not verified is answered 403 with the code email_unverified by the route that needs a verified address, and a verified user is let through", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-verified-only");
        const { client: unverified } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

        await createdUser("grace@example.test", { emailVerified: true });

        const refused = await unverified.send("GET", "/verified-only");
        const verifiedAnswer = await (await SignedInLiveClient.signedIn(application, "grace@example.test", PASSWORD)).send("GET", "/verified-only");

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "email_unverified"]);
        expect([verifiedAnswer.status, SignInProbeApp.whoAmIOf(verifiedAnswer).email]).toEqual([200, "grace@example.test"]);
    });
});

describe("deleted and retired users", () =>
{
    liveTest("a user retired with Auth.deleteUser() has their session's row deleted, so their open browser is a guest's at its next request", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-retired-revoked");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

        expect(await Auth.deleteUser(userId)).toBe(true);
        expect(await store.sessionCountOf(userId)).toBe(0);
        expect((await whoAmI(client)).userId).toBeNull();
    });

    liveTest("a user retired by a statement of the app's own, with their session's row left behind, is a guest at that session's next request, which deletes the row", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-retired-by-sql");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

        await store.retireUser(userId);

        expect(await store.sessionCountOf(userId)).toBe(1);
        expect((await whoAmI(client)).userId).toBeNull();
        expect(await store.sessionCountOf(userId)).toBe(0);
    });

    liveTest("a retired user's own, correct password signs nobody in, and is answered as any failed sign-in is", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-retired-sign-in");

        await createdUser("ada@example.test");
        await Auth.deleteUser(await createdUser("retired@example.test"));

        const client = new SignedInLiveClient(application);
        const refused = SessionLiveApp.withoutRequestId(await client.send("POST", "/sign-in", { json: { email: "retired@example.test", password: PASSWORD } }));

        expect(refused).toEqual(await wrongPasswordAnswer(application));
        expect((await whoAmI(client)).userId).toBeNull();
    });

    liveTest("a retired user is sent neither a reset link nor a magic link, and no link is made for them", async () =>
    {
        const mailServer = await LocalSmtpServer.start();
        const { application } = await servedApp("voltis-live-sign-in-retired-no-mail", mailServer.mailerConfig());
        const requester = new SignedInLiveClient(application);

        await createdUser("ada@example.test", { emailVerified: true });

        const retiredId = await createdUser("retired@example.test", { emailVerified: true });

        await Auth.deleteUser(retiredId);
        await requester.send("POST", "/password/forgot", { json: { email: "retired@example.test" } });
        await requester.send("POST", "/magic-link/send", { json: { email: "retired@example.test" } });

        // A live user's link is asked for last: once it has arrived, any
        // mail for the retired user, sent inside its own request, would
        // have arrived before it.
        await requester.send("POST", "/password/forgot", { json: { email: "ada@example.test" } });
        await ReceivedAuthMails.waitForNextSentTo(mailServer, "ada@example.test");

        expect(mailServer.mails.map((mail) => mail.envelopeRecipients)).toEqual([["ada@example.test"]]);
        expect([
            await store.rowsOfUser(AuthLiveTable.ResetTokens, retiredId),
            await store.rowsOfUser(AuthLiveTable.MagicLinks, retiredId),
        ]).toEqual([[], []]);
    });

    liveTest("a user hard-deleted with Auth.deleteUser({ hardDelete: true }) has their session's row deleted with them, so their open browser is a guest's", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-hard-deleted");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

        expect(await Auth.deleteUser(userId, { hardDelete: true })).toBe(true);
        expect([await store.rowsOfUser(AuthLiveTable.Users, userId), await store.sessionCountOf(userId)]).toEqual([[], 0]);
        expect((await whoAmI(client)).userId).toBeNull();
    });

    liveTest("a user whose row a statement of the app's own deleted is a guest at their session's next request, which deletes the session's row", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-deleted-by-sql");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

        await store.deleteUserRow(userId);

        expect(await store.sessionCountOf(userId)).toBe(1);
        expect((await whoAmI(client)).userId).toBeNull();
        expect(await store.sessionCountOf(userId)).toBe(0);
    });

    liveTest("a write from the session of a user whose row is gone is refused 401, as a guest's is, and brings nothing back", async () =>
    {
        const { application } = await servedApp("voltis-live-sign-in-deleted-write");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

        await store.deleteUserRow(userId);

        const refused = await client.send("POST", "/password/change", { json: { currentPassword: PASSWORD, password: NEW_PASSWORD } });

        expect(refused.status).toBe(401);
        expect([await store.rowsOfUser(AuthLiveTable.Users, userId), await store.sessionCountOf(userId)]).toEqual([[], 0]);
    });
});

describe("the reason a sign-out is reported with, over a socket", () =>
{
    liveTest("signing out reports UserSignedOutEvent once, with the reason signed-out, naming the session row Postgres held", async () =>
    {
        const { app, application } = await servedApp("voltis-live-sign-in-reason-signed-out");
        const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const sessionRow = await onlySessionRowOf(userId);
        const eventsBefore = AuthLiveApp.eventsIn(app.eventsFile).length;

        await client.send("POST", "/sign-out");
        await whoAmI(client);

        expect(eventsNamed(app.eventsFile, "UserSignedOutEvent", eventsBefore).map((event) => event.fields)).toEqual([
            expect.objectContaining({ userId: Number(userId), sessionId: sessionRow.id, reason: SignOutReason.SignedOut }),
        ]);
    });

    liveTest("another user signing in on the session reports the first user signed out once, with the reason replaced-by-sign-in, before the second user's sign-in", async () =>
    {
        const { app, application } = await servedApp("voltis-live-sign-in-reason-replaced");
        const { client, userId: adaId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const graceId = await createdUser("grace@example.test");
        const eventsBefore = AuthLiveApp.eventsIn(app.eventsFile).length;

        await client.send("POST", "/sign-in", { json: { email: "grace@example.test", password: PASSWORD } });
        await whoAmI(client);

        expect(AuthLiveApp.eventsIn(app.eventsFile).slice(eventsBefore).map((event) => [event.name, String(event.fields["userId"])])).toEqual([
            ["UserSignedOutEvent", adaId],
            ["UserSignedInEvent", graceId],
        ]);
        expect(signOutsSince(app.eventsFile, eventsBefore)).toEqual([[adaId, SignOutReason.ReplacedBySignIn]]);
    });

    liveTest("a session whose sign-in was saved after its user was deleted is ended at its next request, reported once with the reason user-gone", async () =>
    {
        const { app, application } = await servedApp("voltis-live-sign-in-reason-user-gone");
        const userId = await createdUser("ada@example.test");
        const signingInBrowser = new SignedInLiveClient(application);

        await signingInBrowser.fetchCsrfToken();

        const signingIn = signingInBrowser.send("POST", "/sign-in-then-wait", { json: { email: "ada@example.test", password: PASSWORD } });

        await RequestGates.heldAt(SignInProbeGates.AfterSignIn);
        await Auth.deleteUser(userId);
        RequestGates.open(SignInProbeGates.AfterSignIn);

        const signedInAnswer = await signingIn;
        const eventsBefore = AuthLiveApp.eventsIn(app.eventsFile).length;
        const nextRequest = await whoAmI(signingInBrowser);

        await whoAmI(signingInBrowser);

        expect(signedInAnswer.status).toBe(200);
        expect(nextRequest.userId).toBeNull();
        expect(signOutsSince(app.eventsFile, eventsBefore)).toEqual([[userId, SignOutReason.UserGone]]);
    });

    liveTest.each([
        {
            label: "a change of password from another browser",
            applicationName: "voltis-live-sign-in-reason-revoked-change",
            endSessions: async (changingBrowser: SignedInLiveClient) =>
            {
                await changingBrowser.send("POST", "/password/change", { json: { currentPassword: PASSWORD, password: NEW_PASSWORD } });
            },
        },
        {
            label: "the user's retirement with Auth.deleteUser()",
            applicationName: "voltis-live-sign-in-reason-revoked-delete",
            endSessions: async (_changingBrowser: SignedInLiveClient, userId: string) =>
            {
                await Auth.deleteUser(userId);
            },
        },
    ])("a session whose row $label deleted reports no sign-out at its next request: the revocation ended it, and nothing of it is left to end", async ({ applicationName, endSessions }) =>
    {
        const { app, application } = await servedApp(applicationName);
        const { client: changingBrowser, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const otherBrowser = await SignedInLiveClient.signedIn(application, "ada@example.test", PASSWORD);
        const eventsBefore = AuthLiveApp.eventsIn(app.eventsFile).length;

        await endSessions(changingBrowser, userId);

        expect((await whoAmI(otherBrowser)).userId).toBeNull();
        expect(signOutsSince(app.eventsFile, eventsBefore)).toEqual([]);
    });
});
