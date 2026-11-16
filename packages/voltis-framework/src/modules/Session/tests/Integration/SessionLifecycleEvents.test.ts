import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionClosedError } from "@voltis/modules/Session/Errors/SessionClosedError";
import { SessionInvalidatedEvent } from "@voltis/modules/Session/Events/SessionInvalidatedEvent";
import { SessionRegeneratedEvent } from "@voltis/modules/Session/Events/SessionRegeneratedEvent";
import { SessionsRevokedEvent } from "@voltis/modules/Session/Events/SessionsRevokedEvent";
import { SessionStartedEvent } from "@voltis/modules/Session/Events/SessionStartedEvent";
import { SessionUserAttachedEvent } from "@voltis/modules/Session/Events/SessionUserAttachedEvent";
import { SessionUserDetachedEvent } from "@voltis/modules/Session/Events/SessionUserDetachedEvent";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { EventRecorder } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SessionKernelHarnessOptions } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * The events a request's session dispatches, through the real kernel and
 * a real event dispatcher: which event reports which change, what each
 * carries, and that each goes out only once the write it reports stands.
 * An event for a save that never happened would tell a listener that a
 * user signed in, or a session was revoked, when nothing changed.
 */

const CartSession = SessionSchema.define("cart", { coupon: SessionSchema.value<string>() });

const SESSION_EVENT_CLASSES = [
    SessionStartedEvent,
    SessionRegeneratedEvent,
    SessionInvalidatedEvent,
    SessionUserAttachedEvent,
    SessionUserDetachedEvent,
    SessionsRevokedEvent,
] as const;

/** A harness whose session dispatches through a real event dispatcher, with a recorder listening to every session event. */
function harnessWithEvents(
    registerMore: (events: EventRegistrar) => void = () => undefined,
    options: SessionKernelHarnessOptions = {}
): { readonly harness: SessionKernelHarness; readonly recorder: EventRecorder }
{
    const recorder = new EventRecorder();
    const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
    {
        for (const eventClass of SESSION_EVENT_CLASSES)
        {
            events.listen(eventClass, recorder.listenerFor("recorder"));
        }

        registerMore(events);
    });

    return {
        harness: SessionKernelHarness.create({ ...options, frameworkEvents: dispatcher.connectFrameworkEvents() }),
        recorder: recorder,
    };
}

/** The class names of the events the recorder heard, in order. */
function namesHeardBy(recorder: EventRecorder): readonly string[]
{
    return recorder.events().map((event) => readConstructorName(event.constructor));
}

/** The one event of `eventClass` the recorder heard. */
function onlyEventOf<EventType extends FrameworkEvent>(recorder: EventRecorder, eventClass: new (...args: never[]) => EventType): EventType
{
    const heard = recorder.events().filter((event): event is EventType => event instanceof eventClass);

    expect(heard).toHaveLength(1);

    return heard[0] as EventType;
}

/** Registers `handler` on POST `path` behind the session middleware. */
function postRoute(harness: SessionKernelHarness, path: string, handler: RouteHandler): void
{
    harness.route("POST", path, handler);
}

const BROWSER_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

describe("SessionLifecycleEvents — what each change reports", () =>
{
    SessionTestWiring.installIsolation();

    test("the first write stores a session and dispatches SessionStartedEvent with its row id, no user, and the request's client", async () =>
    {
        const { harness, recorder } = harnessWithEvents();

        postRoute(harness, "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });

        await harness.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });

        const started = onlyEventOf(recorder, SessionStartedEvent);
        const stored = harness.wiring.driver.storedRecords();

        expect(namesHeardBy(recorder)).toEqual(["SessionStartedEvent"]);
        expect([started.sessionId, started.userId, started.userAgent]).toEqual([stored[0]?.id, null, BROWSER_USER_AGENT]);
    });

    test("regenerate() on a stored session dispatches SessionRegeneratedEvent with the row id, which the rotation keeps", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ userId: 7, values: { "cart.coupon": "SPRING" } });

        postRoute(harness, "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });

        await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        const regenerated = onlyEventOf(recorder, SessionRegeneratedEvent);

        expect(namesHeardBy(recorder)).toEqual(["SessionRegeneratedEvent"]);
        expect([regenerated.sessionId, regenerated.userId]).toEqual([seeded.record.id, 7]);
    });

    test("attachUser() on a stored session dispatches SessionUserAttachedEvent naming the new user and the one before", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ userId: 7, values: { "cart.coupon": "SPRING" } });

        postRoute(harness, "/sign-in", (context) =>
        {
            context.session.attachUser(42);

            return context.response.json({ ok: true });
        });

        await harness.send("/sign-in", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        const attached = onlyEventOf(recorder, SessionUserAttachedEvent);

        expect(namesHeardBy(recorder)).toEqual(["SessionUserAttachedEvent"]);
        expect([attached.sessionId, attached.userId, attached.previousUserId]).toEqual([seeded.record.id, 42, 7]);
    });

    test("attachUser() on a guest with no stored session dispatches SessionStartedEvent, then SessionUserAttachedEvent with no previous user", async () =>
    {
        const { harness, recorder } = harnessWithEvents();

        postRoute(harness, "/sign-in", (context) =>
        {
            context.session.attachUser(42);

            return context.response.json({ ok: true });
        });

        await harness.send("/sign-in", { method: "POST", headers: { Accept: "application/json" } });

        const started = onlyEventOf(recorder, SessionStartedEvent);
        const attached = onlyEventOf(recorder, SessionUserAttachedEvent);

        expect(namesHeardBy(recorder)).toEqual(["SessionStartedEvent", "SessionUserAttachedEvent"]);
        expect([started.userId, attached.sessionId, attached.userId, attached.previousUserId]).toEqual([42, started.sessionId, 42, null]);
    });

    test("detachUser() dispatches SessionUserDetachedEvent naming the user removed", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ userId: 42 });

        postRoute(harness, "/detach", (context) =>
        {
            context.session.detachUser();

            return context.response.json({ ok: true });
        });

        await harness.send("/detach", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        const detached = onlyEventOf(recorder, SessionUserDetachedEvent);

        expect(namesHeardBy(recorder)).toEqual(["SessionUserDetachedEvent"]);
        expect([detached.sessionId, detached.userId]).toEqual([seeded.record.id, 42]);
    });

    test("invalidate() dispatches SessionInvalidatedEvent naming the deleted row and its user", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ userId: 42 });

        postRoute(harness, "/sign-out", (context) =>
        {
            context.session.invalidate();

            return context.response.json({ ok: true });
        });

        await harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        const invalidated = onlyEventOf(recorder, SessionInvalidatedEvent);

        expect(namesHeardBy(recorder)).toEqual(["SessionInvalidatedEvent"]);
        expect([invalidated.sessionId, invalidated.userId]).toEqual([seeded.record.id, 42]);
    });

    test("invalidate() then a write dispatches SessionInvalidatedEvent for the old row, then SessionStartedEvent for the new one", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ userId: 42 });

        postRoute(harness, "/sign-out", (context) =>
        {
            context.session.invalidate();
            context.session.put(CartSession.coupon, "GUEST");

            return context.response.json({ ok: true });
        });

        await harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        const invalidated = onlyEventOf(recorder, SessionInvalidatedEvent);
        const started = onlyEventOf(recorder, SessionStartedEvent);

        expect(namesHeardBy(recorder)).toEqual(["SessionInvalidatedEvent", "SessionStartedEvent"]);
        expect(invalidated.sessionId).toBe(seeded.record.id);
        expect([started.sessionId === seeded.record.id, started.userId]).toEqual([false, null]);
    });

    test("revokeOthers() dispatches SessionsRevokedEvent at once, scoped to the user and sparing the session asking, with the count", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const asking = await harness.wiring.withSession({ userId: 42 });

        await harness.wiring.withSession({ userId: 42 });
        await harness.wiring.withSession({ userId: 42 });
        await harness.wiring.withSession({ userId: 9 });

        postRoute(harness, "/sign-out-others", async (context) =>
        {
            const revokedCount = await context.session.revokeOthers();

            return context.response.json({ revokedCount: revokedCount });
        });

        const sent = await harness.send("/sign-out-others", { method: "POST", cookieHeader: asking.cookieHeader, headers: { Accept: "application/json" } });
        const revoked = onlyEventOf(recorder, SessionsRevokedEvent);

        expect(await sent.response.json()).toEqual({ revokedCount: 2 });
        expect(namesHeardBy(recorder)).toEqual(["SessionsRevokedEvent"]);
        expect([revoked.scope, revoked.revokedCount]).toEqual([{ kind: "user", userId: 42, sparedSessionId: asking.record.id }, 2]);
    });

    test("a save that changes only values, an activity write and a read dispatch nothing", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ lastActivityAt: SessionTestWiring.FROZEN_AT.minus({ days: 1 }) });

        postRoute(harness, "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });
        harness.route("GET", "/cart", (context) => context.response.json({ coupon: context.session.get(CartSession.coupon) ?? null }));

        await harness.send("/cart", { cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });
        await harness.send("/cart/coupon", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        expect(harness.wiring.driver.callsOf("touch")).toBe(1);
        expect(harness.wiring.driver.callsOf("save")).toBe(1);
        expect(namesHeardBy(recorder)).toEqual([]);
    });

    test("the events have been delivered by the time the kernel hands back the response", async () =>
    {
        const { harness, recorder } = harnessWithEvents();

        postRoute(harness, "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });

        const pending = harness.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });

        expect(namesHeardBy(recorder)).toEqual([]);

        await pending;

        expect(namesHeardBy(recorder)).toEqual(["SessionStartedEvent"]);
    });
});

describe("SessionLifecycleEvents — only once the write stands", () =>
{
    SessionTestWiring.installIsolation();

    test("a save superseded by a rotation in another request dispatches nothing", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ userId: 7 });
        const { promise: held, resolve: release } = Promise.withResolvers<void>();
        const { promise: entered, resolve: markEntered } = Promise.withResolvers<void>();

        postRoute(harness, "/slow-sign-in", async (context) =>
        {
            context.session.get(CartSession.coupon);
            markEntered();
            await held;
            context.session.attachUser(42);

            return context.response.json({ ok: true });
        });
        postRoute(harness, "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });

        const slow = harness.send("/slow-sign-in", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        await entered;
        await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });
        release();
        await slow;

        expect(namesHeardBy(recorder)).toEqual(["SessionRegeneratedEvent"]);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)?.userId).toBe(7);
    });

    test("a save that fails dispatches nothing", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ userId: 7 });

        postRoute(harness, "/sign-in", (context) =>
        {
            context.session.attachUser(42);

            return context.response.json({ ok: true });
        });
        harness.wiring.driver.failNext("save", new Error("The store refused the write."));

        const sent = await harness.send("/sign-in", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        expect(sent.response.status).toBe(500);
        expect(namesHeardBy(recorder)).toEqual([]);
    });

    test("an invalidation whose new session's insert fails dispatches neither event, though the deletion stood", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const seeded = await harness.wiring.withSession({ userId: 42 });

        postRoute(harness, "/sign-out", (context) =>
        {
            context.session.invalidate();
            context.session.put(CartSession.coupon, "GUEST");

            return context.response.json({ ok: true });
        });
        harness.wiring.driver.failNext("create", new Error("The store refused the write."));

        const sent = await harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        expect(sent.response.status).toBe(500);
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(namesHeardBy(recorder)).toEqual([]);
    });

    test("an aborted request dispatches nothing", async () =>
    {
        const { harness, recorder } = harnessWithEvents();
        const broker = RequestAbortBroker.standalone();

        postRoute(harness, "/sign-in", (context) =>
        {
            context.session.attachUser(42);
            broker.abortForClientDisconnect();

            return context.response.json({ ok: true });
        });

        await harness.send("/sign-in", { method: "POST", abortBroker: broker, headers: { Accept: "application/json" } });

        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(namesHeardBy(recorder)).toEqual([]);
    });
});

describe("SessionLifecycleEvents — listeners", () =>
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

    test("a listener that throws is logged on Events, and the response, its cookie and the save are unchanged", async () =>
    {
        const { harness } = harnessWithEvents((events) =>
        {
            events.listen(SessionStartedEvent, () =>
            {
                throw new Error("The welcome notice could not be queued.");
            });
        });

        postRoute(harness, "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });

        const sent = await harness.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });
        const records = await recordsCapturedOnChannel(transport, "Events");

        expect(sent.response.status).toBe(200);
        expect(sent.sessionSetCookie).not.toBeNull();
        expect(harness.wiring.driver.storedRecords()).toHaveLength(1);
        expect(records.map((record) => [record.levelName, record.context["event"], record.context["error"]])).toEqual([
            ["ERROR", "SessionStartedEvent", "The welcome notice could not be queued."],
        ]);
    });

    test("a listener that reaches for the request's session meets SessionClosedError: the session was saved before the event went out", async () =>
    {
        let keptSession: RequestSession | null = null;
        const met: unknown[] = [];
        const { harness } = harnessWithEvents((events) =>
        {
            events.listen(SessionStartedEvent, () =>
            {
                met.push(FailureCapture.thrown(() => keptSession?.put(CartSession.coupon, "FROM LISTENER")));
            });
        });

        postRoute(harness, "/cart/coupon", (context) =>
        {
            keptSession = context.session;
            keptSession.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });

        await harness.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });

        expect(met).toHaveLength(1);
        expect(met[0]).toBeInstanceOf(SessionClosedError);
        expect(harness.wiring.driver.storedRecords().map((record) => record.values)).toEqual([{ "cart.coupon": "SPRING" }]);
    });
});
