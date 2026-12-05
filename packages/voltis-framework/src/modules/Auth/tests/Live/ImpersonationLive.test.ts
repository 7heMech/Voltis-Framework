import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ImpersonationEndReason } from "@voltis/modules/Auth/Enums/ImpersonationEndReason";
import type { Application } from "@voltis/modules/System/Application";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { ComposedAuthLiveApp, RecordedAuthEvent } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore, AuthLiveTable } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { ImpersonationProbeApp } from "@voltis/modules/Testing/Internal/Auth/ImpersonationProbeApp";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * Signing in as another user, as a browser meets it: over a real
 * socket, against Postgres. The default suite pins each check of an
 * impersonation over a fake database and an in-memory kernel; this file
 * pins what only a served app and a real database show: read-only mode
 * judged for the route the real router matched, a method spoofed with
 * `_method` included; the session's ID as the browser's cookie holds it
 * while it lasts and once it is stopped; an admin demoted in the
 * database while it lasts; the time limit passed by the start the
 * session row stores; and a record edited in the session row. That
 * starting gives the session a new ID, so the cookie from before signs
 * nobody in, is pinned with every other change of the session's user
 * in `SignInLive.test.ts`.
 *
 * The app is the auth live fixture with the `ImpersonationProbe` module
 * (`ImpersonationProbeApp`), whose rule lets only an admin sign in as
 * another user, an admin being a user whose stored last name says so.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

/** A user a case signed up, with the client that is signed in as them. */
type SignedUpUser = {
    readonly client: SignedInLiveClient;
    readonly id: string;
    readonly email: string;
};

/** A user as the fixture's routes answer one. */
type AnsweredUser = { readonly id: string; readonly email: string };

/** What `/whoami` answers: who the request acts as, and who is behind them. */
type WhoAmI = {
    readonly user: AnsweredUser | null;
    readonly impersonator: AnsweredUser | null;
    readonly isImpersonating: boolean;
};

/** An app served for one case, with an admin signed in as another user. */
type ImpersonationUnderWay = {
    readonly app: ComposedAuthLiveApp;
    readonly application: Application;
    readonly admin: SignedUpUser;
    readonly target: SignedUpUser;
};

/** A way an impersonation ends by itself, made to happen between two requests. */
type EndingCause = {
    readonly cause: string;
    readonly reason: ImpersonationEndReason;
    readonly bringAbout: (underWay: ImpersonationUnderWay) => Promise<void>;
};

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_impersonation" });
const store = new AuthLiveStore(harness);

/** The password every user the file signs up is given. */
const PASSWORD = "correct horse battery staple";

/** The key the framework keeps the impersonation record under, in a session row's `payload`. */
const IMPERSONATION_KEY = "$auth_impersonation";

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

async function servedApp(applicationName: string): Promise<{ readonly app: ComposedAuthLiveApp; readonly application: Application }>
{
    return await AuthLiveApp.serve(harness, ImpersonationProbeApp.options(applicationName));
}

/**
 * Signs a new user up through the fixture's sign-up route, which signs
 * them in, at an address made from their first name.
 */
async function signedUp(application: Application, firstName: string): Promise<SignedUpUser>
{
    const email = `${firstName.toLowerCase()}@example.test`;
    const { client, userId } = await SignedInLiveClient.signedUp(application, email, PASSWORD, { firstName: firstName });

    return { client: client, id: userId, email: email };
}

/** An app served for the case, an admin and a user who is not one, and the admin signed in as that user. */
async function impersonationUnderWay(applicationName: string): Promise<ImpersonationUnderWay>
{
    const { app, application } = await servedApp(applicationName);
    const admin = await signedUp(application, "Ada");
    const target = await signedUp(application, "Tom");

    await ImpersonationProbeApp.setAdmin(harness, admin.id, true);

    const started = await admin.client.send("POST", "/impersonate", { json: { userId: target.id } });

    expect(started.status).toBe(200);

    return { app: app, application: application, admin: admin, target: target };
}

async function whoIs(client: SignedInLiveClient): Promise<WhoAmI>
{
    return JSON.parse((await client.send("GET", "/whoami")).body) as WhoAmI;
}

/** Who a request carrying `cookie` acts as, as a browser that still held that cookie would be told. */
async function whoIsBehindCookie(application: Application, cookie: string | null): Promise<WhoAmI>
{
    return JSON.parse((await SessionLiveApp.sendTo(application.serverUrl, "GET", "/whoami", { cookie: cookie })).body) as WhoAmI;
}

/** The address the users table holds for the user whose id is `userId`. */
async function storedEmailOf(userId: string): Promise<unknown>
{
    const [usersRow] = await store.rowsOfUser(AuthLiveTable.Users, userId);

    return usersRow?.["email"];
}

/** The `payload` of every session row whose user is `userId`. */
async function sessionPayloadsOf(userId: string): Promise<readonly Record<string, unknown>[]>
{
    return (await store.rowsOfUser(AuthLiveTable.Sessions, userId)).map((row) => row["payload"] as Record<string, unknown>);
}

/** Replaces one field of the impersonation record the session rows of `sessionUserId` store, as a statement run against the table would. */
async function editStoredImpersonation(sessionUserId: string, fieldName: string, valueAsJson: string): Promise<void>
{
    const result = await harness.adminExecute(
        `update ${harness.qualifiedName("sessions")} set payload = jsonb_set(payload, $2::text[], $3::jsonb) where user_id::text = $1 and payload ? $4`,
        [sessionUserId, `{${IMPERSONATION_KEY},${fieldName}}`, valueAsJson, IMPERSONATION_KEY]
    );

    expect(result.affectedCount).toBe(1);
}

/**
 * Moves the start the stored impersonation record holds back by its
 * whole time limit and a second, so its limit has passed by the
 * session row's own times.
 */
async function moveStoredStartPastItsLimit(sessionUserId: string): Promise<void>
{
    const record = `payload -> '${IMPERSONATION_KEY}'`;
    const result = await harness.adminExecute(
        `update ${harness.qualifiedName("sessions")} set payload = jsonb_set(payload, $2::text[], ` +
        `to_jsonb((${record} ->> 'startedAtMs')::bigint - (${record} ->> 'maxDurationMs')::bigint - 1000)) ` +
        `where user_id::text = $1 and payload ? $3`,
        [sessionUserId, `{${IMPERSONATION_KEY},startedAtMs}`, IMPERSONATION_KEY]
    );

    expect(result.affectedCount).toBe(1);
}

/** The events of `eventName` the app has written so far. */
function eventsNamed(app: ComposedAuthLiveApp, eventName: string): readonly RecordedAuthEvent[]
{
    return AuthLiveApp.eventsIn(app.eventsFile).filter((event) => event.name === eventName);
}

/** Waits for the app to write one more auth event than `alreadyWritten`, and answers the events written after those. */
async function eventsAfter(app: ComposedAuthLiveApp, alreadyWritten: number): Promise<readonly RecordedAuthEvent[]>
{
    return (await AuthLiveApp.waitForEvents(app.eventsFile, alreadyWritten + 1)).slice(alreadyWritten);
}

/**
 * Each way an impersonation ends by itself that a request finds as it
 * arrives, made to happen between two requests: the rule now says no,
 * the time limit has passed, and the other user is gone.
 */
const ENDING_CAUSES: readonly EndingCause[] = [
    {
        cause: "the admin was demoted in the database",
        reason: ImpersonationEndReason.RuleRefused,
        bringAbout: async (underWay) => await ImpersonationProbeApp.setAdmin(harness, underWay.admin.id, false),
    },
    {
        cause: "the session row's stored start is older than its time limit",
        reason: ImpersonationEndReason.TimeLimit,
        bringAbout: async (underWay) => await moveStoredStartPastItsLimit(underWay.admin.id),
    },
    {
        cause: "the other user was retired",
        reason: ImpersonationEndReason.UserGone,
        bringAbout: async (underWay) => await store.retireUser(underWay.target.id),
    },
];

describe("ImpersonationLive — who may sign in as another user", () =>
{
    LiveApp.installTeardown();

    liveTest("a user the app's rule does not allow is refused with a 403 whose code is impersonation_refused, and stays themself", async () =>
    {
        const { app, application } = await servedApp("voltis-live-auth-imp-refused");
        const plain = await signedUp(application, "Pat");
        const target = await signedUp(application, "Tom");

        const refused = await plain.client.send("POST", "/impersonate", { json: { userId: target.id } });

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "impersonation_refused"]);
        // The rule's own wording, which a refusal for naming oneself or for
        // already impersonating does not use.
        expect(JSON.parse(refused.body).message).toContain("not allowed to sign in as this user");
        expect(await whoIs(plain.client)).toEqual({ user: { id: plain.id, email: plain.email }, impersonator: null, isImpersonating: false });
        expect((await sessionPayloadsOf(plain.id))[0]?.[IMPERSONATION_KEY]).toBeUndefined();
        expect(eventsNamed(app, "ImpersonationStartedEvent")).toEqual([]);
    });

    liveTest("the user a refused request named is untouched: they go on as themself", async () =>
    {
        const { application } = await servedApp("voltis-live-auth-imp-refused-target");
        const plain = await signedUp(application, "Pat");
        const target = await signedUp(application, "Tom");

        await plain.client.send("POST", "/impersonate", { json: { userId: target.id } });

        expect(await whoIs(target.client)).toEqual({ user: { id: target.id, email: target.email }, impersonator: null, isImpersonating: false });
    });

    liveTest("an admin the rule allows acts as the other user from the next request on, with the admin named behind them", async () =>
    {
        const { app, admin, target } = await impersonationUnderWay("voltis-live-auth-imp-started");

        expect(await whoIs(admin.client)).toEqual({
            user: { id: target.id, email: target.email },
            impersonator: { id: admin.id, email: admin.email },
            isImpersonating: true,
        });

        const [started] = eventsNamed(app, "ImpersonationStartedEvent");

        expect([started?.fields["impersonatorId"], started?.fields["userId"]].map(String)).toEqual([admin.id, target.id]);
    });

    liveTest("the session stays the admin's own: its row keeps the admin as its user, and holds the record of who they act as", async () =>
    {
        const { admin, target } = await impersonationUnderWay("voltis-live-auth-imp-own-row");

        const adminPayloads = await sessionPayloadsOf(admin.id);
        const record = adminPayloads[0]?.[IMPERSONATION_KEY] as Record<string, unknown> | undefined;

        expect(adminPayloads).toHaveLength(1);
        expect([record?.["impersonatorId"], record?.["userId"], record?.["readOnly"]].map(String)).toEqual([admin.id, target.id, "true"]);
    });

    liveTest("the other user's own session is untouched: they go on as themself while an admin acts as them", async () =>
    {
        const { admin, target } = await impersonationUnderWay("voltis-live-auth-imp-target-session");

        expect((await whoIs(admin.client)).user?.id).toBe(target.id);
        expect(await whoIs(target.client)).toEqual({ user: { id: target.id, email: target.email }, impersonator: null, isImpersonating: false });
    });
});

describe("ImpersonationLive — read-only while it lasts", () =>
{
    LiveApp.installTeardown();

    liveTest.each(["POST", "PUT", "PATCH", "DELETE"])(
        "a %s to a route without the mark is refused with impersonation_read_only before its handler runs, so the other user's address is unchanged",
        async (method) =>
        {
            const { app, admin, target } = await impersonationUnderWay(`voltis-live-auth-imp-read-only-${method.toLowerCase()}`);

            const refused = await admin.client.send(method, "/account/email", { json: { email: "taken-over@example.test" } });

            expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "impersonation_read_only"]);
            expect(await storedEmailOf(target.id)).toBe(target.email);
            expect(eventsNamed(app, "EmailChangedEvent")).toEqual([]);
        }
    );

    liveTest("a route whose own middleware holds AllowWhileImpersonatingMiddleware is let through, and runs as the other user", async () =>
    {
        const { admin, target } = await impersonationUnderWay("voltis-live-auth-imp-marked");

        const noted = await admin.client.send("POST", "/notes");

        expect(noted.status).toBe(200);
        expect(JSON.parse(noted.body)).toEqual({ ranAs: { id: target.id, email: target.email } });
    });

    liveTest("a POST that asks to be handled as a DELETE is judged as the DELETE route it is handled by, which has no mark, though the POST route on that path has one", async () =>
    {
        const { admin, target } = await impersonationUnderWay("voltis-live-auth-imp-spoofed");

        const spoofed = await admin.client.send("POST", "/notes?_method=DELETE");

        expect([spoofed.status, SessionLiveApp.errorCodeOf(spoofed)]).toEqual([403, "impersonation_read_only"]);
        expect((await whoIs(admin.client)).user?.id).toBe(target.id);
    });

    liveTest("the app's admin-only route refuses an admin while they act as a user who is not one, since the request acts as that user", async () =>
    {
        const { application } = await servedApp("voltis-live-auth-imp-admin-route");
        const admin = await signedUp(application, "Ada");
        const target = await signedUp(application, "Tom");

        await ImpersonationProbeApp.setAdmin(harness, admin.id, true);

        const asThemself = await admin.client.send("GET", "/admin/users");

        await admin.client.send("POST", "/impersonate", { json: { userId: target.id } });

        const asTheOtherUser = await admin.client.send("GET", "/admin/users");

        await admin.client.send("POST", "/impersonation/stop");

        const afterStopping = await admin.client.send("GET", "/admin/users");

        expect([asThemself.status, asTheOtherUser.status, afterStopping.status]).toEqual([200, 403, 200]);
        expect(SessionLiveApp.errorCodeOf(asTheOtherUser)).toBe("forbidden");
        expect(JSON.parse(afterStopping.body)).toEqual({ ranAs: { id: admin.id, email: admin.email } });
    });
});

describe("ImpersonationLive — stopping", () =>
{
    LiveApp.installTeardown();

    liveTest("stopping returns the admin to their own account, and reports the end as stopped", async () =>
    {
        const { app, admin, target } = await impersonationUnderWay("voltis-live-auth-imp-stopped");
        const writtenBefore = AuthLiveApp.eventsIn(app.eventsFile).length;

        const stopped = await admin.client.send("POST", "/impersonation/stop");
        const [ended] = await eventsAfter(app, writtenBefore);

        expect(stopped.status).toBe(204);
        expect(await whoIs(admin.client)).toEqual({ user: { id: admin.id, email: admin.email }, impersonator: null, isImpersonating: false });
        expect([ended?.name, ended?.fields["reason"], String(ended?.fields["userId"])]).toEqual(["ImpersonationEndedEvent", ImpersonationEndReason.Stopped, target.id]);
    });

    liveTest("stopping gives the session a new ID and CSRF token, and the cookie used while it lasted signs nobody in", async () =>
    {
        const { application, admin } = await impersonationUnderWay("voltis-live-auth-imp-stop-cookie");
        const cookieWhileItLasted = admin.client.cookie;
        const tokenWhileItLasted = admin.client.csrfToken;

        await admin.client.send("POST", "/impersonation/stop");

        expect(admin.client.cookie).not.toBe(cookieWhileItLasted);
        expect(admin.client.csrfToken).not.toBe(tokenWhileItLasted);
        expect(await whoIsBehindCookie(application, cookieWhileItLasted)).toEqual({ user: null, impersonator: null, isImpersonating: false });
    });
});

describe("ImpersonationLive — it ends by itself, judged as the next request arrives", () =>
{
    LiveApp.installTeardown();

    liveTest.each(ENDING_CAUSES.map((ending) => [ending.cause, ending.reason, ending] as const))(
        "when %s, a read goes on as the admin in their own account, and the end is reported as %s",
        async (_cause, reason, ending) =>
        {
            const underWay = await impersonationUnderWay(`voltis-live-auth-imp-ends-read-${reason}`);
            const { app, admin, target } = underWay;

            await ending.bringAbout(underWay);

            const writtenBefore = AuthLiveApp.eventsIn(app.eventsFile).length;
            const afterwards = await whoIs(admin.client);
            const [ended] = await eventsAfter(app, writtenBefore);

            expect(afterwards).toEqual({ user: { id: admin.id, email: admin.email }, impersonator: null, isImpersonating: false });
            expect([ended?.name, ended?.fields["reason"], String(ended?.fields["userId"])]).toEqual(["ImpersonationEndedEvent", reason, target.id]);
        }
    );

    liveTest.each(ENDING_CAUSES.map((ending) => [ending.cause, ending] as const))(
        "when %s, a write that finds it ended is refused with impersonation_ended, and the other user's address is unchanged",
        async (_cause, ending) =>
        {
            const underWay = await impersonationUnderWay(`voltis-live-auth-imp-ends-write-${ending.reason}`);
            const { admin, target } = underWay;

            await ending.bringAbout(underWay);

            const refused = await admin.client.send("POST", "/account/email", { json: { email: "taken-over@example.test" } });

            expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "impersonation_ended"]);
            expect([await storedEmailOf(target.id), await storedEmailOf(admin.id)]).toEqual([target.email, admin.email]);
            expect((await whoIs(admin.client)).user?.id).toBe(admin.id);
        }
    );

    liveTest("when the admin's sessions are revoked while it lasts, the next request is a guest's, never the other user's", async () =>
    {
        const { application, admin } = await impersonationUnderWay("voltis-live-auth-imp-revoked");

        const revoked = await SessionLiveApp.sendTo(application.serverUrl, "POST", `/operator/users/${admin.id}/sessions/revoke`);

        expect(JSON.parse(revoked.body)).toEqual({ revoked: 1 });
        expect(await whoIs(admin.client)).toEqual({ user: null, impersonator: null, isImpersonating: false });
    });
});

describe("ImpersonationLive — a record the session row holds is checked as it is read", () =>
{
    LiveApp.installTeardown();

    liveTest.each([
        ["readOnly", "text where true or false belongs", (_underWay: ImpersonationUnderWay) => JSON.stringify("false")],
        ["impersonatorId", "an id that is not the session's own user's", (underWay: ImpersonationUnderWay) => JSON.stringify(Number(underWay.target.id))],
    ] as const)(
        "a stored record whose %s holds %s is removed, and the request goes on as the admin, never as the other user",
        async (fieldName, _description, editedValueOf) =>
        {
            const underWay = await impersonationUnderWay(`voltis-live-auth-imp-record-${fieldName.toLowerCase()}`);
            const { admin } = underWay;

            await editStoredImpersonation(admin.id, fieldName, editedValueOf(underWay));

            expect(await whoIs(admin.client)).toEqual({ user: { id: admin.id, email: admin.email }, impersonator: null, isImpersonating: false });
            expect((await sessionPayloadsOf(admin.id))[0]?.[IMPERSONATION_KEY]).toBeUndefined();
        }
    );
});
