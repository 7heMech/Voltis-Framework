import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { VoltisClient } from "@voltis/modules/Client/VoltisClient";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import type { Application } from "@voltis/modules/System/Application";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { ImpersonationProbeApp } from "@voltis/modules/Testing/Internal/Auth/ImpersonationProbeApp";
import type { ImpersonationProbeAppSettings } from "@voltis/modules/Testing/Internal/Auth/ImpersonationProbeApp";
import { ReceivedAuthMails } from "@voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import { CookieKeepingFetch } from "@voltis/modules/Testing/Internal/Client/CookieKeepingFetch";
import { FakeClientPage } from "@voltis/modules/Testing/Internal/Client/FakeClientPage";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveEventStream } from "@voltis/modules/Testing/Internal/Http/LiveEventStream";
import type { LiveEventStreamEnding } from "@voltis/modules/Testing/Internal/Http/LiveEventStream";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";

/**
 * Open streams ended with their session, over real sockets, against
 * Postgres. A stream is one request that stays open, so no later
 * request of it is judged: the server process holding it ends it at
 * once when that process ends its session, and the recheck ends it at
 * its next turn when another process, or a change only the database
 * shows, ended the session. The default suite drives the registry with
 * a fake timer; this file shows the same endings as a browser reads
 * them, the close itself and the request each teardown runs as. The
 * browser's reconnect that follows is a guest's, which the default
 * suite's `AuthenticatedStreamRegistry.test.ts` pins.
 *
 * Its app is the auth live fixture with the `ImpersonationProbe` module
 * (`ImpersonationProbeApp`), served in this process. The cases about
 * one process compose it with no recheck at all, so a stream that ends
 * was ended by the request that ended its session. The cases about the
 * recheck keep the fixture's turn of one second, and those about
 * another process start a second process of the same app, on the same
 * database. A browser is a `CookieKeepingFetch`, with a `VoltisClient`
 * for each tab, so two tabs on two processes send the same session.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

/** A user a case signed up, in the browser that is signed in as them. */
type BrowserUser = {
    readonly browser: CookieKeepingFetch;
    readonly id: string;
    readonly email: string;
};

/** What the fixture's stream says first: who it was opened as, and who was behind them. */
type StreamOpenedAs = {
    readonly user: { readonly id: string; readonly email: string } | null;
    readonly impersonator: { readonly id: string; readonly email: string } | null;
};

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_streams" });
const store = new AuthLiveStore(harness);

/** The password every user the file signs up is given. */
const PASSWORD = "correct horse battery staple";

/** The password a case changes or resets a user's to. */
const NEW_PASSWORD = "another horse battery staple";

/**
 * How long a stream the recheck's next turn must end is given. The
 * fixture rechecks every second, so the turn comes within one interval
 * of the change; the rest is the turn's reads and the close reaching
 * the browser, with room for a loaded machine. It pins the limit the
 * framework accepts, a stream in another process staying open no
 * longer than the recheck interval: a recheck that ran only every
 * third interval or less often would fail it.
 */
const NEXT_TURN_BOUND_MS = 2_500;

/** How long a stream its own process ends is given, which happens as the request that ended its session is answered. */
const OWN_PROCESS_BOUND_MS = 2_000;

/** How long a case that waits for turns of the recheck, and may start a second process of the app, may take. */
const RECHECK_CASE_TIMEOUT_MS = 40_000;

/** The message the fixture's stream logs as it is torn down. */
const TEARDOWN_MESSAGE = "A probe stream was torn down.";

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

/** A tab of `browser` on a page the server at `serverUrl` served, which asks that server for its CSRF token. */
function tabAt(browser: CookieKeepingFetch, serverUrl: string): VoltisClient
{
    return new VoltisClient({ page: new FakeClientPage({ origin: new URL(serverUrl).origin }), fetch: browser.fetch, csrfTokenPath: "/csrf-token" });
}

async function servedApp(applicationName: string, settings: ImpersonationProbeAppSettings = {}): Promise<Application>
{
    return (await AuthLiveApp.serve(harness, ImpersonationProbeApp.options(applicationName, settings))).application;
}

/** Starts a second process of the app, on the same database, once the app served here has installed its tables. */
async function otherProcessOfTheApp(applicationName: string): Promise<SubprocessApp>
{
    const otherApp = await AuthLiveApp.compose(harness, ImpersonationProbeApp.options(applicationName));

    return await SubprocessApp.start(otherApp.composedRoot, { readiness: { kind: "status-file" } });
}

/** Signs a new user up in a browser of their own, which the sign-up signs in. */
async function signedUpIn(serverUrl: string, firstName: string): Promise<BrowserUser>
{
    const browser = new CookieKeepingFetch();
    const email = `${firstName.toLowerCase()}@example.test`;
    const signedUp = await tabAt(browser, serverUrl).post<{ readonly id: string }>("/sign-up", { email: email, password: PASSWORD, firstName: firstName });

    if (signedUp.ok === false)
    {
        throw new Error(`Signing ${email} up was refused: ${signedUp.error.message}`);
    }

    return { browser: browser, id: signedUp.data.id, email: email };
}

/** Signs an existing user in, in a browser of its own, as a second device would. */
async function signedInElsewhere(serverUrl: string, email: string): Promise<CookieKeepingFetch>
{
    const browser = new CookieKeepingFetch();
    const signedIn = await tabAt(browser, serverUrl).post("/sign-in", { email: email, password: PASSWORD });

    if (signedIn.ok === false)
    {
        throw new Error(`Signing ${email} in was refused: ${signedIn.error.message}`);
    }

    return browser;
}

/** Opens the fixture's stream in `browser`, and waits for it to say who it was opened as, so its producer has started. */
async function openedStream(serverUrl: string, browser: CookieKeepingFetch, marker: string = "unmarked"): Promise<{ readonly stream: LiveEventStream; readonly openedAs: StreamOpenedAs }>
{
    const stream = await LiveEventStream.open(new URL(`/stream?marker=${marker}`, serverUrl).href, browser.cookieHeader);

    expect(stream.status).toBe(200);

    return { stream: stream, openedAs: await stream.firstEventData<StreamOpenedAs>() };
}

/** How the stream ended, failing the case when it is still open after `boundMs`. */
async function endingOf(stream: LiveEventStream, boundMs: number): Promise<LiveEventStreamEnding>
{
    const ending = await stream.endingWithin(boundMs);

    if (ending === null)
    {
        throw new Error(`The stream was still open ${boundMs} ms later.`);
    }

    return ending;
}

/** Deletes every session row of the user whose id is `userId`, as a revocation run against the table would. */
async function deleteSessionRowsOf(userId: string): Promise<void>
{
    await harness.adminExecute(`delete from ${harness.qualifiedName("sessions")} where user_id::text = $1`, [userId]);
}

/**
 * Waits for a turn of the recheck that read the database after this
 * call: a sentinel user's stream, whose session row is then deleted,
 * ends at the first turn that reads its absence. Two calls in a row
 * wait for two turns, both after anything the case did before them.
 */
async function aLaterTurnOfTheRecheck(serverUrl: string, sentinelName: string): Promise<void>
{
    const sentinel = await signedUpIn(serverUrl, sentinelName);
    const { stream } = await openedStream(serverUrl, sentinel.browser);

    await deleteSessionRowsOf(sentinel.id);
    await endingOf(stream, NEXT_TURN_BOUND_MS);
}

/** The record the fixture's stream marked `marker` logged as it was torn down, once it has been logged. */
async function teardownRecordOf(capture: CapturingTransport, marker: string): Promise<LogRecord>
{
    const findRecord = (): LogRecord | undefined => capture.records().find((record) =>
    {
        return record.message === TEARDOWN_MESSAGE && record.context["marker"] === marker;
    });

    await waitUntil(() => findRecord() !== undefined, `the stream marked ${marker} logs its teardown`);

    return findRecord() as LogRecord;
}

describe("AuthStreamsLive — ended by its own process, with no recheck to end it", () =>
{
    LiveEventStream.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("a stream ends when its session signs out in the same process, closed cleanly after the server's final comment", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-sign-out", { rechecksOpenStreams: false });
        const user = await signedUpIn(application.serverUrl, "Ada");
        const { stream, openedAs } = await openedStream(application.serverUrl, user.browser);

        const signedOut = await tabAt(user.browser, application.serverUrl).post("/sign-out");
        const ending = await endingOf(stream, OWN_PROCESS_BOUND_MS);

        expect(openedAs.user?.id).toBe(user.id);
        expect(signedOut.status).toBe(204);
        expect(ending.closedCleanly).toBe(true);
        expect(ending.text.endsWith(": session ended\n\n")).toBe(true);
    });

    liveTest("a stream ends when a password reset made in another browser ends its session", async () =>
    {
        const mailServer = await LocalSmtpServer.start();
        const application = await servedApp("voltis-live-auth-streams-reset", { mailer: mailServer.mailerConfig(), rechecksOpenStreams: false });
        const user = await signedUpIn(application.serverUrl, "Ada");
        const { stream } = await openedStream(application.serverUrl, user.browser);
        const otherTab = tabAt(new CookieKeepingFetch(), application.serverUrl);

        await otherTab.post("/password/forgot", { email: user.email });

        const resetMail = await ReceivedAuthMails.waitForNextSentTo(mailServer, user.email);
        const reset = await otherTab.post("/password/reset", { token: ReceivedAuthMails.tokenOf(resetMail), password: NEW_PASSWORD });
        const ending = await endingOf(stream, OWN_PROCESS_BOUND_MS);

        expect(reset.status).toBe(204);
        expect(ending.closedCleanly).toBe(true);
    });

    liveTest("a stream a sign-out ended tears down under its own request's id and its own user's id, never the sign-out request's", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-own-frame", { rechecksOpenStreams: false });
        const capture = LiveApp.captureLogger();
        const user = await signedUpIn(application.serverUrl, "Ada");
        const { stream } = await openedStream(application.serverUrl, user.browser, "signed-out");

        await tabAt(user.browser, application.serverUrl).post("/sign-out");
        await endingOf(stream, OWN_PROCESS_BOUND_MS);

        const signOutRequest = user.browser.requestsTo("/sign-out")[0];
        const teardown = await teardownRecordOf(capture, "signed-out");

        expect(stream.requestId).not.toBeNull();
        expect(signOutRequest?.requestId).not.toBeNull();
        expect(teardown.extra["requestId"]).toBe(stream.requestId);
        expect(teardown.extra["requestId"]).not.toBe(signOutRequest?.requestId);
        expect(String(teardown.extra["userId"])).toBe(user.id);
    });
});

describe("AuthStreamsLive — ended at the recheck's next turn, for what another process or the database alone changed", () =>
{
    // Registered first, so a stream is closed, and the second process
    // stopped, before LiveApp's teardown stops the app and removes its root.
    LiveEventStream.installTeardown();
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    liveTest("a stream whose session another process revokes ends at the recheck's next turn, closed cleanly after the server's final comment", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-revoked");
        const otherProcess = await otherProcessOfTheApp("voltis-live-auth-streams-revoked-other");
        const user = await signedUpIn(application.serverUrl, "Ada");
        const { stream } = await openedStream(application.serverUrl, user.browser);

        const revoked = await otherProcess.fetch(`/operator/users/${user.id}/sessions/revoke`, { method: "POST" });
        const ending = await endingOf(stream, NEXT_TURN_BOUND_MS);

        expect(await revoked.json()).toEqual({ revoked: 1 });
        expect(ending.closedCleanly).toBe(true);
        expect(ending.text.endsWith(": session ended\n\n")).toBe(true);
    }, RECHECK_CASE_TIMEOUT_MS);

    liveTest("a stream the recheck ends, from no request at all, still tears down under its own request's id and its own user's id", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-recheck-frame");
        const otherProcess = await otherProcessOfTheApp("voltis-live-auth-streams-recheck-frame-other");
        const capture = LiveApp.captureLogger();
        const user = await signedUpIn(application.serverUrl, "Ada");
        const { stream } = await openedStream(application.serverUrl, user.browser, "rechecked");

        await otherProcess.fetch(`/operator/users/${user.id}/sessions/revoke`, { method: "POST" });
        await endingOf(stream, NEXT_TURN_BOUND_MS);

        const teardown = await teardownRecordOf(capture, "rechecked");

        expect(stream.requestId).not.toBeNull();
        expect(teardown.extra["requestId"]).toBe(stream.requestId);
        expect(String(teardown.extra["userId"])).toBe(user.id);
    }, RECHECK_CASE_TIMEOUT_MS);

    liveTest("a stream whose user's stamp is replaced in the database, with its session's row left behind as a password set in another process whose revocation failed leaves it, ends at the recheck's next turn", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-stamp");
        const user = await signedUpIn(application.serverUrl, "Ada");
        const { stream } = await openedStream(application.serverUrl, user.browser);

        await harness.adminExecute(
            `update ${harness.qualifiedName("users")} set sessions_invalidated_stamp = gen_random_uuid()::text where id::text = $1`,
            [user.id]
        );

        const ending = await endingOf(stream, NEXT_TURN_BOUND_MS);

        expect(await store.sessionCountOf(user.id)).toBe(1);
        expect(ending.closedCleanly).toBe(true);
    }, RECHECK_CASE_TIMEOUT_MS);

    liveTest.each([
        ["deleted", async (userId: string) => await store.deleteUserRow(userId)],
        ["retired", async (userId: string) => await store.retireUser(userId)],
    ] as const)(
        "a stream whose user is %s in the database, with its session's row left behind as a deletion in another process whose revocation failed leaves it, ends at the recheck's next turn",
        async (howTheUserWent, removeUser) =>
        {
            const application = await servedApp(`voltis-live-auth-streams-user-${howTheUserWent}`);
            const user = await signedUpIn(application.serverUrl, "Ada");
            const { stream } = await openedStream(application.serverUrl, user.browser);

            await removeUser(user.id);

            const ending = await endingOf(stream, NEXT_TURN_BOUND_MS);

            expect(await store.sessionCountOf(user.id)).toBe(1);
            expect(ending.closedCleanly).toBe(true);
        },
        RECHECK_CASE_TIMEOUT_MS
    );

    liveTest("a change of password made through another process keeps the stream of the session that made it open through two later turns, while the stream of the user's other session ends", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-password");
        const otherProcess = await otherProcessOfTheApp("voltis-live-auth-streams-password-other");
        const user = await signedUpIn(application.serverUrl, "Ada");
        const otherDevice = await signedInElsewhere(application.serverUrl, user.email);
        const { stream } = await openedStream(application.serverUrl, user.browser);
        const { stream: otherDeviceStream } = await openedStream(application.serverUrl, otherDevice);

        const changed = await tabAt(user.browser, otherProcess.baseUrl).post("/password/change", { currentPassword: PASSWORD, password: NEW_PASSWORD });

        expect(changed.status).toBe(204);
        expect((await endingOf(otherDeviceStream, NEXT_TURN_BOUND_MS)).closedCleanly).toBe(true);

        await aLaterTurnOfTheRecheck(application.serverUrl, "Sam");
        await aLaterTurnOfTheRecheck(application.serverUrl, "Sue");

        expect(stream.hasEnded).toBe(false);
    }, RECHECK_CASE_TIMEOUT_MS);

    liveTest("stopping through another process ends the stream opened while it lasted at the recheck's next turn, and leaves the admin's own stream open", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-stopped");
        const otherProcess = await otherProcessOfTheApp("voltis-live-auth-streams-stopped-other");
        const admin = await signedUpIn(application.serverUrl, "Ada");
        const target = await signedUpIn(application.serverUrl, "Tom");

        await ImpersonationProbeApp.setAdmin(harness, admin.id, true);

        const { stream: ownStream } = await openedStream(application.serverUrl, admin.browser);

        await tabAt(admin.browser, application.serverUrl).post("/impersonation/start", { userId: target.id });

        const { stream: actingStream, openedAs } = await openedStream(application.serverUrl, admin.browser);
        const stopped = await tabAt(admin.browser, otherProcess.baseUrl).post("/impersonation/stop");

        expect([openedAs.user?.id, openedAs.impersonator?.id]).toEqual([target.id, admin.id]);
        expect(stopped.status).toBe(204);
        expect((await endingOf(actingStream, NEXT_TURN_BOUND_MS)).closedCleanly).toBe(true);

        await aLaterTurnOfTheRecheck(application.serverUrl, "Sam");

        expect(ownStream.hasEnded).toBe(false);
    }, RECHECK_CASE_TIMEOUT_MS);

    liveTest("a stream opened while signed in as another user ends at the recheck's next turn when the admin is demoted in the database, since the rule is asked again", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-demoted");
        const admin = await signedUpIn(application.serverUrl, "Ada");
        const target = await signedUpIn(application.serverUrl, "Tom");

        await ImpersonationProbeApp.setAdmin(harness, admin.id, true);
        await tabAt(admin.browser, application.serverUrl).post("/impersonation/start", { userId: target.id });

        const { stream } = await openedStream(application.serverUrl, admin.browser);

        await ImpersonationProbeApp.setAdmin(harness, admin.id, false);

        const ending = await endingOf(stream, NEXT_TURN_BOUND_MS);

        expect(await store.sessionCountOf(admin.id)).toBe(1);
        expect(ending.closedCleanly).toBe(true);
    }, RECHECK_CASE_TIMEOUT_MS);

    liveTest("a stream opened while signed in as another user ends at the recheck's next turn when another process deletes that user", async () =>
    {
        const application = await servedApp("voltis-live-auth-streams-target-deleted");
        const otherProcess = await otherProcessOfTheApp("voltis-live-auth-streams-target-deleted-other");
        const admin = await signedUpIn(application.serverUrl, "Ada");
        const target = await signedUpIn(application.serverUrl, "Tom");

        await ImpersonationProbeApp.setAdmin(harness, admin.id, true);
        await tabAt(admin.browser, application.serverUrl).post("/impersonation/start", { userId: target.id });

        const { stream } = await openedStream(application.serverUrl, admin.browser);
        const deleted = await otherProcess.fetch(`/operator/users/${target.id}/delete`, { method: "POST" });
        const ending = await endingOf(stream, NEXT_TURN_BOUND_MS);

        expect(await deleted.json()).toEqual({ deleted: true });
        expect(await store.sessionCountOf(admin.id)).toBe(1);
        expect(ending.closedCleanly).toBe(true);
    }, RECHECK_CASE_TIMEOUT_MS);
});
