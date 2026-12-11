import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { SessionsRevokedEvent } from "#voltis/modules/Session/Events/SessionsRevokedEvent";
import type { SessionRevocationScope } from "#voltis/modules/Session/Types/SessionRevocationScope";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionEventRecording } from "#voltis/modules/Testing/Internal/Session/SessionEventRecording";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * Every revocation of stored sessions passes through one reporter, the
 * session manager's and a request's `revokeOthers()` alike, which tells
 * the other framework modules' listeners which sessions it covered and
 * then dispatches `SessionsRevokedEvent`. The Auth module's listener
 * ends the open streams of the sessions covered, so a revocation it is
 * not told of would leave a signed-out user's stream running. This file
 * pins that a listener is told of every revocation, one that deleted
 * nothing included, before the event, that a listener which throws
 * stops neither the others nor the event, and that the event goes out
 * only when a session was deleted.
 */

/** A session wiring whose revocations are recorded: each scope a listener is told of, and each event dispatched, on one timeline. */
function recordedWiring(): { readonly wiring: SessionTestWiring; readonly recording: SessionEventRecording; readonly scopesTold: SessionRevocationScope[] }
{
    const recording = SessionEventRecording.create();
    const wiring = SessionTestWiring.create({ frameworkEvents: recording.frameworkEvents });
    const scopesTold: SessionRevocationScope[] = [];

    wiring.revocationReporter.addListener((scope) =>
    {
        scopesTold.push(scope);
        recording.recorder.note(`listener told: ${scope.kind}`);
    });

    return { wiring: wiring, recording: recording, scopesTold: scopesTold };
}

/** The `SessionsRevokedEvent`s dispatched so far, as their scope and count. */
function revokedEventsOf(recording: SessionEventRecording): readonly { readonly scope: SessionRevocationScope; readonly revokedCount: number }[]
{
    return recording.recorder.events()
        .filter((event): event is SessionsRevokedEvent => event instanceof SessionsRevokedEvent)
        .map((event) => ({ scope: event.scope, revokedCount: event.revokedCount }));
}

describe("SessionRevocationReporter — every revocation is told to the listeners, then reported by its event", () =>
{
    SessionTestWiring.installIsolation();

    test("the manager's revoke() of one session tells the listener before the event, which names the session and one deleted", async () =>
    {
        const { wiring, recording, scopesTold } = recordedWiring();
        const signedIn = await wiring.withSession({ userId: 42 });

        await wiring.manager.revoke(signedIn.record.id);

        expect(scopesTold).toEqual([{ kind: "one-session", sessionId: signedIn.record.id }]);
        expect(revokedEventsOf(recording)).toEqual([{ scope: { kind: "one-session", sessionId: signedIn.record.id }, revokedCount: 1 }]);
        expect(recording.recorder.timeline()).toEqual(["listener told: one-session", "recorder: SessionsRevokedEvent"]);
    });

    test("revokeForUser() tells the listener the one session it covered", async () =>
    {
        const { wiring, recording, scopesTold } = recordedWiring();
        const ownSession = await wiring.withSession({ userId: 42 });

        await wiring.manager.revokeForUser(42, ownSession.record.id);

        expect(scopesTold).toEqual([{ kind: "one-session", sessionId: ownSession.record.id }]);
        expect(revokedEventsOf(recording).map((event) => event.revokedCount)).toEqual([1]);
    });

    test("revokeAllForUser() tells the listener the user and the session it spared", async () =>
    {
        const { wiring, recording, scopesTold } = recordedWiring();
        const spared = await wiring.withSession({ userId: 42 });

        await wiring.withSession({ userId: 42 });
        await wiring.withSession({ userId: 42 });
        await wiring.manager.revokeAllForUser(42, { except: spared.record.id });

        expect(scopesTold).toEqual([{ kind: "user", userId: 42, sparedSessionId: spared.record.id }]);
        expect(revokedEventsOf(recording).map((event) => event.revokedCount)).toEqual([2]);
    });

    test("revokeEverySession() tells the listener it covered everyone", async () =>
    {
        const { wiring, recording, scopesTold } = recordedWiring();

        await wiring.withSession({ userId: 42 });
        await wiring.withSession();
        await wiring.manager.revokeEverySession();

        expect(scopesTold).toEqual([{ kind: "everyone" }]);
        expect(revokedEventsOf(recording)).toEqual([{ scope: { kind: "everyone" }, revokedCount: 2 }]);
    });

    test("a request's revokeOthers() tells the listener the user, sparing the request's own session", async () =>
    {
        const { wiring, recording, scopesTold } = recordedWiring();
        const asking = await wiring.withSession({ userId: 42 });

        await wiring.withSession({ userId: 42 });

        const context = wiring.context(wiring.request("/sign-out-others", { method: "POST", cookieHeader: asking.cookieHeader }));

        await wiring.lifecycle.start(context);
        await context.session.revokeOthers();

        expect(scopesTold).toEqual([{ kind: "user", userId: 42, sparedSessionId: asking.record.id }]);
        expect(revokedEventsOf(recording).map((event) => event.revokedCount)).toEqual([1]);
    });
});

describe("SessionRevocationReporter — a revocation that deleted nothing", () =>
{
    SessionTestWiring.installIsolation();

    test.each([
        ["a session id that is stored nowhere", async (wiring: SessionTestWiring) => await wiring.manager.revoke(Bun.randomUUIDv7())],
        ["another user's session, through revokeForUser()", async (wiring: SessionTestWiring) =>
        {
            const someoneElses = await wiring.withSession({ userId: 9 });

            return await wiring.manager.revokeForUser(42, someoneElses.record.id);
        }],
        ["a user with no sessions, through revokeAllForUser()", async (wiring: SessionTestWiring) => await wiring.manager.revokeAllForUser(42)],
    ])("still tells the listener what it covered, for %s, and dispatches no event", async (_label, revoke) =>
    {
        const { wiring, recording, scopesTold } = recordedWiring();

        await revoke(wiring);

        expect(scopesTold).toHaveLength(1);
        expect(revokedEventsOf(recording)).toEqual([]);
    });
});

describe("SessionRevocationReporter — listeners", () =>
{
    SessionTestWiring.installIsolation();

    let capture: ReturnType<typeof installCapturingLogger>;
    let transport: CapturingTransport;

    beforeEach(() =>
    {
        capture = installCapturingLogger();
        transport = capture.transport;
    });

    afterEach(() =>
    {
        capture.restore();
    });

    test("each listener is told in the order it was added, and an async one is awaited before the next and before the event", async () =>
    {
        const recording = SessionEventRecording.create();
        const wiring = SessionTestWiring.create({ frameworkEvents: recording.frameworkEvents });
        const signedIn = await wiring.withSession({ userId: 42 });

        wiring.revocationReporter.addListener(async () =>
        {
            recording.recorder.note("first listener started");
            await Promise.resolve();
            recording.recorder.note("first listener finished");
        });
        wiring.revocationReporter.addListener(() =>
        {
            recording.recorder.note("second listener told");
        });

        await wiring.manager.revoke(signedIn.record.id);

        expect(recording.recorder.timeline()).toEqual([
            "first listener started",
            "first listener finished",
            "second listener told",
            "recorder: SessionsRevokedEvent",
        ]);
    });

    test.each([
        ["throws", (): void =>
        {
            throw new Error("the streams could not be found");
        }],
        ["rejects", async (): Promise<void> =>
        {
            throw new Error("the streams could not be found");
        }],
    ])("a listener that %s is logged on the Session channel, and neither the next listener nor the event is stopped, nor the revocation's answer", async (_label, failingListener) =>
    {
        const recording = SessionEventRecording.create();
        const wiring = SessionTestWiring.create({ frameworkEvents: recording.frameworkEvents });
        const signedIn = await wiring.withSession({ userId: 42 });
        const scopesToldAfter: SessionRevocationScope[] = [];

        wiring.revocationReporter.addListener(failingListener);
        wiring.revocationReporter.addListener((scope) =>
        {
            scopesToldAfter.push(scope);
        });

        const revocation = await wiring.manager.revoke(signedIn.record.id);
        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(revocation).toEqual({ outcome: "revoked" });
        expect(wiring.driver.storedRecords()).toEqual([]);
        expect(scopesToldAfter).toEqual([{ kind: "one-session", sessionId: signedIn.record.id }]);
        expect(revokedEventsOf(recording).map((event) => event.revokedCount)).toEqual([1]);
        expect(records.map((record) => [record.levelName, record.message.startsWith("A listener told of a revocation of sessions threw.")]))
            .toEqual([["ERROR", true]]);
        expect(records[0]?.context).toMatchObject({ scope: "one-session", error: "the streams could not be found" });
    });
});
