import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Auth } from "@voltis/modules/Auth/Auth";
import { ImpersonationEndReason } from "@voltis/modules/Auth/Enums/ImpersonationEndReason";
import { SignOutReason } from "@voltis/modules/Auth/Enums/SignOutReason";
import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import type { Application } from "@voltis/modules/System/Application";
import { RequestGates } from "@voltis/modules/Testing/Internal/Async/RequestGates";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { BootedAuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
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
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * Requests that race each other over one session, or one user, on real
 * Postgres and a real socket: what only real concurrent requests, the
 * session's real lock and the real rows can show. Each race is held at
 * the sign-in probe's named gates, so it runs in the order its case
 * names every time, never by a lucky timing.
 *
 * It covers a sign-in racing a password reset, which also pins, over a
 * real socket, the sign-out reason session-out-of-date
 * (`SignInLive.test.ts` pins the other reasons), a sign-out racing a
 * request that gives the session a new ID, a change of password and a
 * confirmation of a new address each racing another request of the
 * same session in both orders, two requests of one session both finding
 * its impersonation ended, and two confirmations of a new address sent
 * at once from one session. The rule each holds to:
 * no request of a session signs it in as another user, ends it while
 * another request is changing what it is judged by, or brings back a
 * session another request ended or moved to a new ID. That a change of
 * password or of address gives the session a new ID, so the cookie from
 * before signs nobody in, needs no race and is pinned in
 * `SignInLive.test.ts`.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_session_races" });
const store = new AuthLiveStore(harness);

const PASSWORD = "correct horse battery staple";
const NEW_PASSWORD = "saddle lantern quarry violet";
const NEW_ADDRESS = "ada.new@example.test";

/** How long a case that waits out the session's lock may take: the fixture's lock wait is three seconds. */
const LOCK_WAIT_CASE_TIMEOUT_MS = 20_000;

/**
 * How a race went between a change that writes the user's row under the
 * session's lock and a request of the same session: the browser that
 * made the change and the copy of it the racing request was sent from,
 * each request's answer, and how many session rows Postgres held while
 * the change was held between its write and its save.
 */
type SessionChangeRace = {
    readonly userId: string;
    readonly changing: SignedInLiveClient;
    readonly sameBrowser: SignedInLiveClient;
    readonly changed: SessionLiveAnswer;
    readonly racing: SessionLiveAnswer;
    readonly sessionRowsWhileHeld: number;
};

/** A race whose racing requests ran and answered while the change was held: `/whoami`, then a route that needs a signed-in user. */
type RaceWhileChangeIsHeld = SessionChangeRace & {
    readonly racingOnASignedInRoute: SessionLiveAnswer;
};

/** How a case runs its race, given the app and the change it holds. */
type RaceRunner<RaceType extends SessionChangeRace> = (
    application: Application,
    held: (client: SignedInLiveClient) => Promise<HeldSessionChange>
) => Promise<RaceType>;

/** A change made under the session's lock, held at its gate once it has written the user's row. */
type HeldSessionChange = {
    readonly path: string;
    readonly json: Record<string, unknown>;
    readonly gate: string;
};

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

/** The field `fieldName` of `answer`'s JSON body. */
function fieldOf(answer: SessionLiveAnswer, fieldName: string): unknown
{
    return (JSON.parse(answer.body) as Record<string, unknown>)[fieldName];
}

/** Whether `answer` set the session cookie, which a request that changes nothing about its session never does. */
function setsSessionCookie(answer: SessionLiveAnswer): boolean
{
    return answer.setCookies.some((setCookie) => setCookie.startsWith("user_session="));
}

/** A user made in the booted app with the `Auth` facade, with this file's password, and their id as text. */
async function createdUser(emailAddress: string): Promise<string>
{
    return String(await AuthLiveApp.createUser({ email: emailAddress, password: PASSWORD }));
}

/** The change of password a case races, held once it has written the user's row. */
function heldChangeOfPassword(): HeldSessionChange
{
    return {
        path: "/password/change-then-wait",
        json: { currentPassword: PASSWORD, password: NEW_PASSWORD },
        gate: SignInProbeGates.AfterPasswordChange,
    };
}

/** The confirmation of a new address a case races, held once it has written the user's row, with the code mailed for it. */
async function heldConfirmationOfNewAddress(client: SignedInLiveClient, mailServer: LocalSmtpServer): Promise<HeldSessionChange>
{
    await client.send("POST", "/email-change/request", { json: { email: NEW_ADDRESS, currentPassword: PASSWORD } });

    return {
        path: "/email-change/confirm-then-wait",
        json: { code: ReceivedAuthMails.codeOf(await ReceivedAuthMails.waitForNextSentTo(mailServer, NEW_ADDRESS)) },
        gate: SignInProbeGates.AfterEmailChangeConfirmation,
    };
}

/**
 * Races a change that writes the user's row under the session's lock
 * against requests of the same session that run, and answer, while the
 * change is held between its write and its save.
 */
async function raceWhileChangeIsHeld(
    application: Application,
    held: (client: SignedInLiveClient) => Promise<HeldSessionChange>
): Promise<RaceWhileChangeIsHeld>
{
    const { client: changing, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
    const heldChange = await held(changing);
    const sameBrowser = changing.copyWithSameCookieAndToken();
    const change = changing.send("POST", heldChange.path, { json: heldChange.json });

    await RequestGates.heldAt(heldChange.gate);

    const racing = await sameBrowser.send("GET", "/whoami");
    const racingOnASignedInRoute = await sameBrowser.send("GET", "/account");
    const sessionRowsWhileHeld = await store.sessionCountOf(userId);

    RequestGates.open(heldChange.gate);

    return {
        userId: userId,
        changing: changing,
        sameBrowser: sameBrowser,
        changed: await change,
        racing: racing,
        racingOnASignedInRoute: racingOnASignedInRoute,
        sessionRowsWhileHeld: sessionRowsWhileHeld,
    };
}

/**
 * Races a change that writes the user's row under the session's lock
 * against a request of the same session whose session is read while the
 * change is held between its write and its save, and which answers only
 * after the change has saved the session.
 */
async function raceFinishingAfterTheChange(
    application: Application,
    held: (client: SignedInLiveClient) => Promise<HeldSessionChange>
): Promise<SessionChangeRace>
{
    const { client: changing, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
    const heldChange = await held(changing);
    const sameBrowser = changing.copyWithSameCookieAndToken();
    const change = changing.send("POST", heldChange.path, { json: heldChange.json });

    await RequestGates.heldAt(heldChange.gate);

    const racingRequest = sameBrowser.send("GET", "/whoami-then-wait");

    await RequestGates.heldAt(SignInProbeGates.RacingRequest);

    const sessionRowsWhileHeld = await store.sessionCountOf(userId);

    RequestGates.open(heldChange.gate);

    const changed = await change;

    RequestGates.open(SignInProbeGates.RacingRequest);

    return {
        userId: userId,
        changing: changing,
        sameBrowser: sameBrowser,
        changed: changed,
        racing: await racingRequest,
        sessionRowsWhileHeld: sessionRowsWhileHeld,
    };
}

/** The change of password, raced as `race` runs it, on a fresh app. */
async function passwordChangeRace<RaceType extends SessionChangeRace>(applicationName: string, race: RaceRunner<RaceType>): Promise<RaceType>
{
    const { application } = await servedApp(applicationName);

    return await race(application, async () => heldChangeOfPassword());
}

/** The confirmation of a new address, raced as `race` runs it, on a fresh app with a mail server for its code. */
async function confirmationRace<RaceType extends SessionChangeRace>(applicationName: string, race: RaceRunner<RaceType>): Promise<RaceType>
{
    const mailServer = await LocalSmtpServer.start();
    const { application } = await servedApp(applicationName, mailServer.mailerConfig());

    return await race(application, async (client) => await heldConfirmationOfNewAddress(client, mailServer));
}

/**
 * Two requests of one session, made while its user was signed in as
 * another user, that both find the impersonation ended because the
 * other user's row is gone, held once their sessions are read: each
 * request's answer, the cookie the session held before, and the auth
 * events written once both had answered.
 */
async function bothFindImpersonationEnded(applicationName: string): Promise<{
    readonly application: Application;
    readonly eventsFile: string;
    readonly adminId: string;
    readonly answers: readonly { readonly tab: SignedInLiveClient; readonly answer: SessionLiveAnswer }[];
    readonly cookieBeforeEnding: string | null;
}>
{
    const { app, application } = await servedApp(applicationName);
    const adminId = await createdUser("admin@example.test");
    const adaId = await createdUser("ada@example.test");
    const admin = new SignedInLiveClient(application);

    const signedIn = await admin.send("POST", "/sign-in", { json: { email: "admin@example.test", password: PASSWORD } });
    const started = await admin.send("POST", "/impersonation/start", { json: { userId: Number(adaId) } });

    if (signedIn.status !== 200 || started.status !== 204)
    {
        throw new Error(`The admin could not sign in as Ada: signing in answered ${signedIn.status}, and starting ${started.status}.`);
    }

    await Auth.deleteUser(adaId, { hardDelete: true });

    const firstTab = admin.copyWithSameCookieAndToken();
    const secondTab = admin.copyWithSameCookieAndToken();
    const bothAnswering = Promise.all([firstTab.send("GET", "/whoami-then-wait"), secondTab.send("GET", "/whoami-then-wait")]);

    await RequestGates.heldAt(SignInProbeGates.RacingRequest, 2);
    RequestGates.open(SignInProbeGates.RacingRequest);

    const [firstAnswer, secondAnswer] = await bothAnswering;

    return {
        application: application,
        eventsFile: app.eventsFile,
        adminId: adminId,
        answers: [{ tab: firstTab, answer: firstAnswer }, { tab: secondTab, answer: secondAnswer }],
        cookieBeforeEnding: admin.cookie,
    };
}

/**
 * Two confirmations of one new address sent at once from one session,
 * each held until both have read the session, then let go together:
 * their answers, and the auth events written once both had answered.
 */
async function twoConfirmationsAtOnce(applicationName: string): Promise<{
    readonly userId: string;
    readonly eventsFile: string;
    readonly answers: readonly SessionLiveAnswer[];
}>
{
    const mailServer = await LocalSmtpServer.start();
    const { app, application } = await servedApp(applicationName, mailServer.mailerConfig());
    const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);

    await client.send("POST", "/email-change/request", { json: { email: NEW_ADDRESS, currentPassword: PASSWORD } });

    const code = ReceivedAuthMails.codeOf(await ReceivedAuthMails.waitForNextSentTo(mailServer, NEW_ADDRESS));
    const firstTab = client.copyWithSameCookieAndToken();
    const secondTab = client.copyWithSameCookieAndToken();
    const bothConfirming = Promise.all([
        firstTab.send("POST", "/email-change/confirm-after-wait", { json: { code: code } }),
        secondTab.send("POST", "/email-change/confirm-after-wait", { json: { code: code } }),
    ]);

    await RequestGates.heldAt(SignInProbeGates.BeforeEmailChangeConfirmation, 2);
    RequestGates.open(SignInProbeGates.BeforeEmailChangeConfirmation);

    return { userId: userId, eventsFile: app.eventsFile, answers: await bothConfirming };
}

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

describe("a sign-in racing a password reset", () =>
{
    liveTest("a sign-in that checked the password before a reset, and is saved after it, answers as signed in, and its session is a guest's at its next request, its row deleted and its end reported once with the reason session-out-of-date", async () =>
    {
        const mailServer = await LocalSmtpServer.start();
        const { app, application } = await servedApp("voltis-live-races-sign-in-reset", mailServer.mailerConfig());
        const userId = await createdUser("ada@example.test");

        await new SignedInLiveClient(application).send("POST", "/password/forgot", { json: { email: "ada@example.test" } });

        const resetMail = await ReceivedAuthMails.waitForNextSentTo(mailServer, "ada@example.test");
        const signingInBrowser = new SignedInLiveClient(application);

        await signingInBrowser.fetchCsrfToken();

        const signingIn = signingInBrowser.send("POST", "/sign-in-then-wait", { json: { email: "ada@example.test", password: PASSWORD } });

        await RequestGates.heldAt(SignInProbeGates.AfterSignIn);

        const reset = await new SignedInLiveClient(application).send("POST", "/password/reset", {
            json: { token: ReceivedAuthMails.tokenOf(resetMail), password: NEW_PASSWORD },
        });

        RequestGates.open(SignInProbeGates.AfterSignIn);

        const signedIn = await signingIn;
        const sessionRowsOnceSaved = await store.sessionCountOf(userId);
        const eventsBefore = AuthLiveApp.eventsIn(app.eventsFile).length;
        const nextRequest = await whoAmI(signingInBrowser);

        // A second request of the session finds nothing left to end, so
        // the sign-out is reported once.
        await whoAmI(signingInBrowser);

        const signOuts = AuthLiveApp.eventsIn(app.eventsFile)
            .slice(eventsBefore)
            .filter((event) => event.name === "UserSignedOutEvent")
            .map((event) => [String(event.fields["userId"]), event.fields["reason"]]);

        expect([reset.status, signedIn.status, sessionRowsOnceSaved]).toEqual([204, 200, 1]);
        expect(nextRequest.userId).toBeNull();
        expect(await store.sessionCountOf(userId)).toBe(0);
        expect(signOuts).toEqual([[userId, SignOutReason.SessionOutOfDate]]);
    });
});

describe("a sign-out racing a request that gives the session a new ID", () =>
{
    liveTest("the sign-out still deletes the session's row, so the ID the other request gave the session is a guest's afterwards", async () =>
    {
        const { application } = await servedApp("voltis-live-races-sign-out-new-id");
        const { client: signingOut, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", PASSWORD);
        const otherTab = signingOut.copyWithSameCookieAndToken();
        const signOut = signingOut.send("POST", "/sign-out-after-wait");

        await RequestGates.heldAt(SignInProbeGates.BeforeSignOut);

        const givenNewId = await otherTab.send("POST", "/session/new-id");

        RequestGates.open(SignInProbeGates.BeforeSignOut);

        const signedOut = await signOut;

        expect([givenNewId.status, otherTab.cookie === signingOut.cookie, signedOut.status]).toEqual([204, false, 204]);
        expect((await whoAmI(otherTab)).userId).toBeNull();
        expect(await store.sessionCountOf(userId)).toBe(0);
    });
});

describe("a change of password racing another request of the same session", () =>
{
    liveTest("a request that runs while the change has written the user's row and not yet saved the session is a guest for that one request", async () =>
    {
        const race = await passwordChangeRace("voltis-live-races-password-guest", raceWhileChangeIsHeld);

        expect(SignInProbeApp.whoAmIOf(race.racing)).toMatchObject({ userId: null, isAuthenticated: false });
        expect(race.racingOnASignedInRoute.status).toBe(401);
    });

    liveTest("that request neither deletes the session's row nor tells the browser to drop its cookie", async () =>
    {
        const race = await passwordChangeRace("voltis-live-races-password-kept", raceWhileChangeIsHeld);

        expect(race.sessionRowsWhileHeld).toBe(1);
        expect([setsSessionCookie(race.racing), setsSessionCookie(race.racingOnASignedInRoute)]).toEqual([false, false]);
    });

    liveTest("the request that changed the password answers 204 with the session's new cookie, and is still signed in", async () =>
    {
        const race = await passwordChangeRace("voltis-live-races-password-new-cookie", raceWhileChangeIsHeld);

        expect(race.changed.status).toBe(204);
        expect(race.changing.cookie).not.toBe(race.sameBrowser.cookie);
        expect((await whoAmI(race.changing)).userId).toBe(race.userId);
        expect(await store.sessionCountOf(race.userId)).toBe(1);
    });

    liveTest("in the other order, a request that read the session before the change saved it, and finishes after, is a guest and changes nothing", async () =>
    {
        const race = await passwordChangeRace("voltis-live-races-password-late", raceFinishingAfterTheChange);

        expect(race.changed.status).toBe(204);
        expect([race.racing.status, SignInProbeApp.whoAmIOf(race.racing).isAuthenticated, setsSessionCookie(race.racing)]).toEqual([200, false, false]);
    });

    liveTest("in the other order, the session survives under its new cookie", async () =>
    {
        const race = await passwordChangeRace("voltis-live-races-password-survives", raceFinishingAfterTheChange);

        expect(await store.sessionCountOf(race.userId)).toBe(1);
        expect((await whoAmI(race.changing)).userId).toBe(race.userId);
    });
});

describe("a confirmation of a new address racing another request of the same session", () =>
{
    liveTest("a request that runs while the confirmation has written the user's row and not yet saved the session is a guest for that one request, and neither deletes the session's row nor drops its cookie", async () =>
    {
        const race = await confirmationRace("voltis-live-races-confirm-guest", raceWhileChangeIsHeld);

        expect(SignInProbeApp.whoAmIOf(race.racing)).toMatchObject({ userId: null, isAuthenticated: false });
        expect(race.racingOnASignedInRoute.status).toBe(401);
        expect(race.sessionRowsWhileHeld).toBe(1);
        expect([setsSessionCookie(race.racing), setsSessionCookie(race.racingOnASignedInRoute)]).toEqual([false, false]);
    });

    liveTest("the request that confirmed answers with the session's new cookie, and is still signed in, as the user with the new address", async () =>
    {
        const race = await confirmationRace("voltis-live-races-confirm-new-cookie", raceWhileChangeIsHeld);

        expect([race.changed.status, fieldOf(race.changed, "email")]).toEqual([200, NEW_ADDRESS]);
        expect(race.changing.cookie).not.toBe(race.sameBrowser.cookie);
        expect(await whoAmI(race.changing)).toMatchObject({ userId: race.userId, email: NEW_ADDRESS });
        expect(await store.sessionCountOf(race.userId)).toBe(1);
    });

    liveTest("in the other order, a request that read the session before the confirmation saved it, and finishes after, is a guest and changes nothing", async () =>
    {
        const race = await confirmationRace("voltis-live-races-confirm-late", raceFinishingAfterTheChange);

        expect(race.changed.status).toBe(200);
        expect([race.racing.status, SignInProbeApp.whoAmIOf(race.racing).isAuthenticated, setsSessionCookie(race.racing)]).toEqual([200, false, false]);
    });

    liveTest("in the other order, the session survives under its new cookie", async () =>
    {
        const race = await confirmationRace("voltis-live-races-confirm-survives", raceFinishingAfterTheChange);

        expect(await store.sessionCountOf(race.userId)).toBe(1);
        expect(await whoAmI(race.changing)).toMatchObject({ userId: race.userId, email: NEW_ADDRESS });
    });
});

describe("two requests of one session that both find its impersonation ended", () =>
{
    liveTest("both go on as the impersonator, and one's save gives the session a new ID while the other writes nothing", async () =>
    {
        const ended = await bothFindImpersonationEnded("voltis-live-races-impersonation-saves");
        const savedTabs = ended.answers.filter(({ answer }) => setsSessionCookie(answer));

        expect(ended.answers.map(({ answer }) => [answer.status, SignInProbeApp.whoAmIOf(answer).email, SignInProbeApp.whoAmIOf(answer).isImpersonating])).toEqual([
            [200, "admin@example.test", false],
            [200, "admin@example.test", false],
        ]);
        expect(savedTabs).toHaveLength(1);
        expect(await whoAmI((savedTabs[0] as { tab: SignedInLiveClient }).tab)).toMatchObject({ email: "admin@example.test", isImpersonating: false });
        expect(await store.sessionCountOf(ended.adminId)).toBe(1);
    });

    liveTest("the impersonation is reported as ended once", async () =>
    {
        const ended = await bothFindImpersonationEnded("voltis-live-races-impersonation-event");
        const endedEvents = AuthLiveApp.eventsIn(ended.eventsFile).filter((event) => event.name === "ImpersonationEndedEvent");

        expect(endedEvents.map((event) => event.fields["reason"])).toEqual([ImpersonationEndReason.UserGone]);
    });

    liveTest("a request that arrives with the ID the session held before the impersonation ended is a guest's, and never the other user's", async () =>
    {
        const ended = await bothFindImpersonationEnded("voltis-live-races-impersonation-old-id");
        const answer = await SessionLiveApp.send(ended.application, "GET", "/whoami", { cookie: ended.cookieBeforeEnding });

        expect(SignInProbeApp.whoAmIOf(answer)).toMatchObject({ userId: null, isAuthenticated: false, isImpersonating: false });
    });
});

describe("two confirmations of one new address sent at once from one session", () =>
{
    liveTest("one is answered with the new address, and the other 503 by the session's lock, which the first one's new ID keeps from it", async () =>
    {
        const { answers } = await twoConfirmationsAtOnce("voltis-live-races-two-confirmations");
        const answered = answers
            .map((answer) => [answer.status, fieldOf(answer, answer.status === 200 ? "email" : "code")])
            .toSorted((first, second) => Number(first[0]) - Number(second[0]));

        expect(answered).toEqual([[200, NEW_ADDRESS], [503, "service_unavailable"]]);
    }, LOCK_WAIT_CASE_TIMEOUT_MS);

    liveTest("the address changes once: Postgres holds the new address, and EmailChangedEvent is reported once", async () =>
    {
        const { userId, eventsFile } = await twoConfirmationsAtOnce("voltis-live-races-two-confirmations-once");
        const stored = await store.rowsOfUser(AuthLiveTable.Users, userId);
        const changedEvents = AuthLiveApp.eventsIn(eventsFile).filter((event) => event.name === "EmailChangedEvent");

        expect(stored.map((row) => row["email"])).toEqual([NEW_ADDRESS]);
        expect(changedEvents.map((event) => [event.fields["previousEmail"], event.fields["newEmail"]])).toEqual([["ada@example.test", NEW_ADDRESS]]);
    }, LOCK_WAIT_CASE_TIMEOUT_MS);
});
