import { describe, expect, test } from "bun:test";
import { ImpersonationEndReason } from "#voltis/modules/Auth/Enums/ImpersonationEndReason";
import { SignOutReason } from "#voltis/modules/Auth/Enums/SignOutReason";
import { ImpersonationEndedEvent } from "#voltis/modules/Auth/Events/ImpersonationEndedEvent";
import { UserSignedInEvent } from "#voltis/modules/Auth/Events/UserSignedInEvent";
import { UserSignedOutEvent } from "#voltis/modules/Auth/Events/UserSignedOutEvent";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext, RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionFrameworkKeys } from "#voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";

/**
 * Which sign-in events a request's session save reports, and when. The
 * events are dispatched from the end of the session's own save, by
 * comparing who the session belonged to when the request began with who
 * it belongs to now, so an app's listeners hear only of a change that
 * stands. This file drives each outcome of a save through the kernel: a
 * save that changed nothing, a sign-in and a sign-out made through
 * `context.session` itself, a sign-in and a sign-out in one request, a
 * save another request superseded, a session the loader ended or left
 * locked, and an impersonation ended with its session. It also pins the
 * reason each sign-out is reported with, by which a listener tells a
 * sign-out the visitor asked for from the end of an old session.
 */

const PASSWORD = "correct horse battery staple";

const ADA_ID = 1;
const GRACE_ID = 2;

/** A stamp of a stamp's shape that is not the one `heldRow()` gives a user. */
const OTHER_STAMP = "00000000-0000-0000-0000-000000000000";

/** A lock owner of the shape the session store takes: a uuid. */
const ANOTHER_REQUESTS_LOCK_OWNER = "8d5e0c1a-2b3c-4d5e-8f60-718293a4b5c6";

function whoAmI(context: RouteContext): HttpResponse
{
    return context.response.json({ user: context.user === null ? null : TestUsersTable.rowOf(context.user).email });
}

async function attachDirectly(context: RouteContext): Promise<HttpResponse>
{
    context.session.attachUser((await context.request.json<{ userId: SessionUserId }>()).userId);

    return context.response.noContent();
}

function detachDirectly(context: RouteContext): HttpResponse
{
    context.session.detachUser();

    return context.response.noContent();
}

function invalidateDirectly(context: RouteContext): HttpResponse
{
    context.session.invalidate();

    return context.response.noContent();
}

/** Signs the session's user out through `context.auth`. */
async function signOut(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.invalidateSession();

    return context.response.noContent();
}

/** Signs Ada in and out again within one request. */
async function signInThenOut(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.authenticate({ email: "ada@example.test", password: PASSWORD } as never);
    await context.auth.invalidateSession();

    return context.response.noContent();
}

/** Signs the session's user out, then Grace in, within one request. */
async function signOutThenInAsGrace(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.invalidateSession();
    await context.auth.authenticate({ email: "grace@example.test", password: PASSWORD } as never);

    return context.response.noContent();
}

function rotateSessionId(context: RouteContext): HttpResponse
{
    context.session.regenerate();

    return context.response.noContent();
}

async function impersonateGrace(context: RouteContext): Promise<HttpResponse>
{
    // Not read-only, so the session can then be ended by a request that changes something.
    await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: GRACE_ID }), { readOnly: false });

    return context.response.noContent();
}

/**
 * A route that attaches Grace through `context.session`, tells `reached`
 * it has, then waits for `released` before its session is saved: the
 * window another request of the same session runs in.
 */
function attachGraceOnceReleased(reached: PromiseWithResolvers<void>, released: Promise<void>): RouteHandler
{
    return async function attachGraceThenWait(context: RouteContext): Promise<HttpResponse>
    {
        context.session.attachUser(GRACE_ID);
        reached.resolve();
        await released;

        return context.response.noContent();
    };
}

/** A wiring whose users table holds Ada and Grace, with the routes that change who a session belongs to. */
async function wiringWithUsers(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);
    const passwordHash = await wiring.hashes.make(PASSWORD);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: ADA_ID, email: "ada@example.test", passwordHash: passwordHash }),
        TestUsersTable.heldRow({ id: GRACE_ID, email: "grace@example.test", firstName: "Grace", passwordHash: passwordHash }),
    ]);
    wiring.signInRoute();
    wiring.webRoute("GET", "/whoami", whoAmI);
    wiring.webRoute("POST", "/attach-directly", attachDirectly);
    wiring.webRoute("POST", "/detach-directly", detachDirectly);
    wiring.webRoute("POST", "/invalidate-directly", invalidateDirectly);
    wiring.webRoute("POST", "/sign-in-then-out", signInThenOut);
    wiring.webRoute("POST", "/sign-out-then-in-as-grace", signOutThenInAsGrace);
    wiring.webRoute("POST", "/rotate", rotateSessionId);
    wiring.webRoute("POST", "/impersonate-grace", impersonateGrace);

    return wiring;
}

/** The sign-out events heard since `heardBefore` events, in order, by user and the reason each gives. */
function signOutReasonsSince(wiring: AuthTestWiring, heardBefore: number): readonly (readonly [SessionUserId, SignOutReason])[]
{
    return wiring.events.recorder.events().slice(heardBefore).flatMap((event): (readonly [SessionUserId, SignOutReason])[] =>
    {
        return event instanceof UserSignedOutEvent ? [[event.userId, event.reason]] : [];
    });
}

/** The sign-in and sign-out events heard since `heardBefore` events, in order, by kind and user. */
function signInChangesSince(wiring: AuthTestWiring, heardBefore: number): readonly (readonly [string, SessionUserId])[]
{
    return wiring.events.recorder.events().slice(heardBefore).flatMap((event): (readonly [string, SessionUserId])[] =>
    {
        if (event instanceof UserSignedOutEvent)
        {
            return [["signed-out", event.userId]];
        }

        return event instanceof UserSignedInEvent ? [["signed-in", event.userId]] : [];
    });
}

AuthTestWiring.installIsolation();

describe("SessionChangeReporter — what a request's save reports", () =>
{
    test("a save that changed nothing reports neither a sign-in nor a sign-out", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const heardBefore = wiring.events.recorder.events().length;

        await client.send("GET", "/whoami");

        expect(signInChangesSince(wiring, heardBefore)).toEqual([]);
    });

    test("a user attached through context.session is reported as signed in, though the app called nothing of the Auth module", async () =>
    {
        const wiring = await wiringWithUsers();

        await wiring.client().send("POST", "/attach-directly", { json: { userId: GRACE_ID } });

        expect(signInChangesSince(wiring, 0)).toEqual([["signed-in", GRACE_ID]]);
    });

    test("a user detached through context.session is reported as signed out, though the session's values are kept", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const heardBefore = wiring.events.recorder.events().length;

        await client.send("POST", "/detach-directly");

        expect(signInChangesSince(wiring, heardBefore)).toEqual([["signed-out", ADA_ID]]);
    });

    test("a session invalidated through context.session is reported as its user signed out", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const heardBefore = wiring.events.recorder.events().length;

        await client.send("POST", "/invalidate-directly");

        expect(signInChangesSince(wiring, heardBefore)).toEqual([["signed-out", ADA_ID]]);
    });

    test("a sign-in and a sign-out made in one request report nothing, since the session ends as it began, with no user", async () =>
    {
        const wiring = await wiringWithUsers();

        const answered = await wiring.client().send("POST", "/sign-in-then-out");

        expect(answered.response.status).toBe(204);
        expect(signInChangesSince(wiring, 0)).toEqual([]);
    });

    test("a sign-out and another user's sign-in in one request report both: the first user signed out, then the second signed in", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const heardBefore = wiring.events.recorder.events().length;

        await client.send("POST", "/sign-out-then-in-as-grace");

        expect(signInChangesSince(wiring, heardBefore)).toEqual([["signed-out", ADA_ID], ["signed-in", GRACE_ID]]);
    });

    test("a save another request superseded reports no sign-in, since nothing the request did to the session stands", async () =>
    {
        const wiring = await wiringWithUsers();
        const reached = Promise.withResolvers<void>();
        const released = Promise.withResolvers<void>();

        wiring.webRoute("POST", "/attach-grace-slowly", attachGraceOnceReleased(reached, released.promise));

        const client = wiring.client();
        const guestCookie = SessionKernelHarness.cookieHeaderOf(await client.fetchCsrfToken());
        const slowAttach = client.send("POST", "/attach-grace-slowly");

        await reached.promise;

        // Another tab of the same browser replaces the session's ID first.
        const rotated = await wiring.harness.send("/rotate", {
            method: "POST",
            cookieHeader: guestCookie,
            headers: { "Accept": "application/json", "Sec-Fetch-Site": "same-origin", "X-CSRF-Token": client.csrfToken ?? "" },
        });

        released.resolve();

        const [settledAttach] = await Promise.allSettled([slowAttach]);

        expect(rotated.response.status).toBe(204);
        expect(settledAttach.status === "fulfilled" ? settledAttach.value.response.status : settledAttach.reason).toBe(204);
        expect(wiring.sessionStore.storedRecords().map((record) => record.userId)).toEqual([null]);
        expect(signInChangesSince(wiring, 0)).toEqual([]);
    });
});

describe("SessionChangeReporter — a session the loader ends", () =>
{
    test("an out-of-date session the loader ends is reported as its user signed out", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await wiring.sessions?.withSession({ userId: ADA_ID, values: { [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: OTHER_STAMP } });

        await wiring.harness.send("/whoami", { cookieHeader: session?.cookieHeader ?? null, headers: { Accept: "application/json" } });

        expect(signInChangesSince(wiring, 0)).toEqual([["signed-out", ADA_ID]]);
    });

    test("an out-of-date session left in place because another request holds its lock reports nothing", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await wiring.sessions?.withSession({ userId: ADA_ID, values: { [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: OTHER_STAMP } });

        if (session === undefined)
        {
            throw new Error("The wiring was built with no Session module.");
        }

        await wiring.sessionStore.acquireLock(session.record.id, session.record.tokenHash, ANOTHER_REQUESTS_LOCK_OWNER, AuthTestWiring.FROZEN_AT, AuthTestWiring.FROZEN_AT.plus({ seconds: 30 }));
        await wiring.harness.send("/whoami", { cookieHeader: session.cookieHeader, headers: { Accept: "application/json" } });

        expect(signInChangesSince(wiring, 0)).toEqual([]);
    });
});

describe("SessionChangeReporter — an impersonation ended with its session", () =>
{
    test("a session invalidated through context.session while signed in as another user reports the impersonation ended with its session, beside the impersonator's sign-out", async () =>
    {
        const wiring = await wiringWithUsers({ allowImpersonationWhen: () => true });
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        await client.send("POST", "/impersonate-grace");

        const heardBefore = wiring.events.recorder.events().length;

        const invalidated = await client.send("POST", "/invalidate-directly");

        expect(invalidated.response.status).toBe(204);

        const endedEvent = wiring.events.onlyEventOf(ImpersonationEndedEvent);

        expect([endedEvent.impersonatorId, endedEvent.userId, endedEvent.reason]).toEqual([ADA_ID, GRACE_ID, ImpersonationEndReason.SessionEnded]);
        expect(signInChangesSince(wiring, heardBefore)).toEqual([["signed-out", ADA_ID]]);
    });
});

describe("SessionChangeReporter — the reason a sign-out is reported with", () =>
{
    test("context.auth.invalidateSession() reports SignedOut: the visitor asked to sign out", async () =>
    {
        const wiring = await wiringWithUsers();

        wiring.webRoute("POST", "/sign-out", signOut);

        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const heardBefore = wiring.events.recorder.events().length;

        await client.send("POST", "/sign-out");

        expect(signOutReasonsSince(wiring, heardBefore)).toEqual([[ADA_ID, SignOutReason.SignedOut]]);
    });

    test("another user signing in on the session reports ReplacedBySignIn for the user who held it", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const heardBefore = wiring.events.recorder.events().length;

        await client.signIn(AuthTestWiring.SIGN_IN_PATH, "grace@example.test", PASSWORD);

        expect(signOutReasonsSince(wiring, heardBefore)).toEqual([[ADA_ID, SignOutReason.ReplacedBySignIn]]);
    });

    test("a session the loader ends because its stamp is no longer the user's reports SessionOutOfDate", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await wiring.sessionWiring.withSession({ userId: ADA_ID, values: { [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: OTHER_STAMP } });

        await wiring.harness.send("/whoami", { cookieHeader: session.cookieHeader, headers: { Accept: "application/json" } });

        expect(signOutReasonsSince(wiring, 0)).toEqual([[ADA_ID, SignOutReason.SessionOutOfDate]]);
    });

    test("a session the loader ends because its user's row is gone reports UserGone", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await wiring.sessionWiring.withSession({ userId: ADA_ID, values: { [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: TestUsersTable.STORED_STAMP } });

        wiring.database.replaceHeldRows(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: GRACE_ID, email: "grace@example.test" })]);
        await wiring.harness.send("/whoami", { cookieHeader: session.cookieHeader, headers: { Accept: "application/json" } });

        expect(signOutReasonsSince(wiring, 0)).toEqual([[ADA_ID, SignOutReason.UserGone]]);
    });

    test.each([
        ["detached", "/detach-directly"],
        ["invalidated", "/invalidate-directly"],
    ])("a user %s through context.session itself reports Direct, since no auth call took them off", async (_change, path) =>
    {
        const wiring = await wiringWithUsers();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const heardBefore = wiring.events.recorder.events().length;

        await client.send("POST", path);

        expect(signOutReasonsSince(wiring, heardBefore)).toEqual([[ADA_ID, SignOutReason.Direct]]);
    });

    test("the first reason stands: an out-of-date session that the route then signs out still reports SessionOutOfDate", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await wiring.sessionWiring.withSession({ userId: ADA_ID, values: { [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: OTHER_STAMP } });

        wiring.webRoute("GET", "/sign-out-now", signOut);
        await wiring.harness.send("/sign-out-now", { cookieHeader: session.cookieHeader, headers: { Accept: "application/json" } });

        expect(signOutReasonsSince(wiring, 0)).toEqual([[ADA_ID, SignOutReason.SessionOutOfDate]]);
    });
});
