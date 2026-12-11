import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { SessionInTransactionError } from "#voltis/modules/Session/Errors/SessionInTransactionError";
import { SessionNotStartedError } from "#voltis/modules/Session/Errors/SessionNotStartedError";
import { SessionLockMiddleware } from "#voltis/modules/Session/Middleware/SessionLockMiddleware";
import { SessionMiddleware } from "#voltis/modules/Session/Middleware/SessionMiddleware";
import { SessionSchema } from "#voltis/modules/Session/SessionSchema";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ensureTestLoggerBootstrapped, installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { InMemorySessionDriver } from "#voltis/modules/Testing/Internal/Session/InMemorySessionDriver";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SessionKernelHarnessOptions } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SeededSession } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

/**
 * The session lock, through the real kernel: on a route that reads a
 * value and writes it back, one session's requests take turns, each
 * working on what the last one saved. A request that waits too long is
 * refused with a 503 the client can retry, a lease is only ever released
 * by the request that holds it, and a request that ran past its lease is
 * logged, since another request may have run beside it.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const CartSession = SessionSchema.define("cart", {
    coupon: SessionSchema.value<string>(),
    note: SessionSchema.value<string>(),
});

const JSON_REQUEST = { Accept: "application/json" } as const;

/** Lock owners of other requests, each a uuid, as a request's lock owner always is. */
const ANOTHER_REQUEST = "0197a77e-4000-7000-8000-000000000001";

const THE_NEXT_REQUEST = "0197a77e-4000-7000-8000-000000000002";

const A_REQUEST_ON_ANOTHER_SERVER = "0197a77e-4000-7000-8000-000000000003";

/** Lock settings short enough that every wait here is tens of milliseconds. */
function lockSettings(waitMs: number): SessionKernelHarnessOptions
{
    return { session: { lock: { lease: Duration.ofSeconds(30), wait: Duration.ofMilliseconds(waitMs) } } };
}

/** Takes `seeded`'s lock for another request, as one in flight on the same session holds it. */
async function holdLockElsewhere(driver: InMemorySessionDriver, seeded: SeededSession, owner: string = ANOTHER_REQUEST): Promise<void>
{
    const outcome = await driver.acquireLock(seeded.record.id, seeded.record.tokenHash, owner, Clock.now(), Clock.now().plus({ seconds: 30 }));

    expect(outcome.outcome).toBe("acquired");
}

/** Records when each ask for the lock was made, in milliseconds on the performance clock. */
function recordLockAsks(driver: InMemorySessionDriver): number[]
{
    const askedAtMs: number[] = [];
    const acquireLock = driver.acquireLock.bind(driver);

    driver.acquireLock = async (...lockArguments: Parameters<InMemorySessionDriver["acquireLock"]>) =>
    {
        askedAtMs.push(performance.now());

        return await acquireLock(...lockArguments);
    };

    return askedAtMs;
}

/** The pauses between consecutive asks. */
function pausesBetween(askedAtMs: readonly number[]): readonly number[]
{
    return askedAtMs.slice(1).map((askedAt, index) => askedAt - (askedAtMs[index] as number));
}

/** A harness with a locked route that counts its runs and answers the coupon it read. */
function harnessWithLockedRoute(options: SessionKernelHarnessOptions): { readonly harness: SessionKernelHarness; readonly runs: { count: number } }
{
    const harness = SessionKernelHarness.create(options);
    const runs = { count: 0 };

    harness.route("POST", "/cart/apply", (context) =>
    {
        runs.count += 1;
        context.session.put(CartSession.note, "applied");

        return context.response.json({ coupon: context.session.get(CartSession.coupon) ?? null });
    }, { locked: true });

    return { harness: harness, runs: runs };
}

describe("SessionLockMiddleware — waiting for a lock another request holds", () =>
{
    SessionTestWiring.installIsolation();

    test("the request asks again in growing pauses, then is refused with 503 and Retry-After: 1, its handler never run", async () =>
    {
        const { harness, runs } = harnessWithLockedRoute(lockSettings(200));
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        await holdLockElsewhere(harness.wiring.driver, seeded);

        const askedAtMs = recordLockAsks(harness.wiring.driver);
        const startedAtMs = performance.now();
        const sent = await harness.send("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        const waitedMs = performance.now() - startedAtMs;
        const pauses = pausesBetween(askedAtMs);

        expect(sent.response.status).toBe(503);
        expect(sent.response.headers.get("Retry-After")).toBe("1");
        expect(runs.count).toBe(0);
        expect(waitedMs).toBeGreaterThanOrEqual(190);
        expect(waitedMs).toBeLessThan(600);
        expect(pauses.length).toBeGreaterThanOrEqual(3);
        // The pauses double from 25 milliseconds: 25, 50, 100. A pause can
        // only run long, on a loaded machine, never short, so each is held
        // to its own floor rather than to the pause before it, which a
        // long first pause would raise.
        expect(pauses[0]).toBeGreaterThanOrEqual(20);
        expect(pauses[1]).toBeGreaterThanOrEqual(45);
        expect(pauses[2]).toBeGreaterThanOrEqual(95);
        expect(harness.wiring.driver.storedLease(seeded.record.id)?.lockOwner).toBe(ANOTHER_REQUEST);
        expect(harness.wiring.driver.callsOf("releaseLock")).toBe(0);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toEqual(seeded.record);
    });

    slowTest("the pause between asks stops growing at 250 milliseconds", async () =>
    {
        const { harness } = harnessWithLockedRoute(lockSettings(1_200));
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        await holdLockElsewhere(harness.wiring.driver, seeded);

        const askedAtMs = recordLockAsks(harness.wiring.driver);

        await harness.send("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        const pauses = pausesBetween(askedAtMs);

        expect(Math.max(...pauses)).toBeLessThan(300);
        expect(pauses.filter((pauseMs) => pauseMs >= 230).length).toBeGreaterThanOrEqual(2);
    }, 5_000);

    test("the request's own signal ends the wait at once, long before the configured wait runs out", async () =>
    {
        const { harness, runs } = harnessWithLockedRoute(lockSettings(5_000));
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const broker = RequestAbortBroker.standalone();

        await holdLockElsewhere(harness.wiring.driver, seeded);
        setTimeout(() => broker.abortForClientDisconnect(), 40);

        const startedAtMs = performance.now();

        await harness.send("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader, abortBroker: broker, headers: JSON_REQUEST });

        expect(performance.now() - startedAtMs).toBeLessThan(1_000);
        expect(runs.count).toBe(0);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toEqual(seeded.record);
    });

    test("once the holder releases the lock the waiting request takes it, and works on the values the holder saved", async () =>
    {
        const harness = SessionKernelHarness.create(lockSettings(2_000));
        const { promise: holderMayFinish, resolve: letHolderFinish } = Promise.withResolvers<void>();
        const { promise: waiterHasAsked, resolve: markWaiterAsked } = Promise.withResolvers<void>();

        harness.route("POST", "/cart/hold", async (context) =>
        {
            await holderMayFinish;
            context.session.put(CartSession.coupon, "FROM HOLDER");

            return context.response.json({ ok: true });
        }, { locked: true });
        harness.route("POST", "/cart/read", (context) => context.response.json({ coupon: context.session.get(CartSession.coupon) ?? null }), { locked: true });

        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "BEFORE" } });
        const askedAtMs = recordLockAsks(harness.wiring.driver);
        const holder = harness.send("/cart/hold", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        const waiter = harness.send("/cart/read", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        const pollForSecondAsk = setInterval(() =>
        {
            if (askedAtMs.length >= 3)
            {
                markWaiterAsked();
            }
        }, 1);

        await waiterHasAsked;
        clearInterval(pollForSecondAsk);
        letHolderFinish();

        await holder;

        const waited = await waiter;

        expect(await waited.response.json()).toEqual({ coupon: "FROM HOLDER" });
        expect(harness.wiring.driver.storedLease(seeded.record.id)).toEqual({ lockOwner: null, lockedUntil: null });
    });

    test("what the request changed before it took the lock is kept over the values it reloads with the lock", async () =>
    {
        const wiring = SessionTestWiring.create();
        const seeded = await wiring.withSession({ values: { "cart.coupon": "BEFORE", "cart.note": "stored" } });
        const context = wiring.context(wiring.request("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader }));

        await wiring.lifecycle.start(context);
        context.session.put(CartSession.note, "this request's");
        wiring.driver.seed({ ...seeded.record, values: { "cart.coupon": "SAVED MEANWHILE", "cart.note": "stored" } });
        await wiring.lifecycle.lock(context);

        expect(context.session.get(CartSession.coupon)).toBe("SAVED MEANWHILE");
        expect(context.session.get(CartSession.note)).toBe("this request's");

        await wiring.lifecycle.finalise(context, "completed");

        expect(wiring.driver.storedRecord(seeded.record.id)?.values).toEqual({ "cart.coupon": "SAVED MEANWHILE", "cart.note": "this request's" });
        expect(wiring.driver.storedLease(seeded.record.id)).toEqual({ lockOwner: null, lockedUntil: null });
    });
});

describe("SessionLockMiddleware — when there is nothing to lock", () =>
{
    SessionTestWiring.installIsolation();

    test("a request with no stored session passes through without asking for a lock", async () =>
    {
        const { harness, runs } = harnessWithLockedRoute(lockSettings(200));
        const sent = await harness.send("/cart/apply", { method: "POST", headers: JSON_REQUEST });

        expect(sent.response.status).toBe(200);
        expect(runs.count).toBe(1);
        expect(harness.wiring.driver.callsOf("acquireLock")).toBe(0);
    });

    test("with sessions turned off the lock passes through and the store is never asked", async () =>
    {
        const harness = SessionKernelHarness.create({ session: { enabled: false } });
        let ran = false;

        harness.route("POST", "/cart/apply", (context) =>
        {
            ran = true;

            return context.response.json({ ok: true });
        }, { locked: true });

        const sent = await harness.send("/cart/apply", { method: "POST", cookieHeader: await harness.wiring.cookieHeaderFor("not-an-id"), headers: JSON_REQUEST });

        expect(sent.response.status).toBe(200);
        expect(ran).toBe(true);
        expect(harness.wiring.driver.calls).toEqual([]);
    });

    test("running before the session middleware throws SessionNotStartedError, so the route fails without running its handler", async () =>
    {
        const harness = SessionKernelHarness.create(lockSettings(200));
        let ran = false;

        harness.plainRoute("POST", "/cart/apply", (context) =>
        {
            ran = true;

            return context.response.json({ ok: true });
        }).middleware(SessionLockMiddleware, SessionMiddleware);

        const seeded = await harness.wiring.withSession();
        const sent = await harness.send("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        const context = harness.wiring.context(harness.wiring.request("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader }));
        const failure = await FailureCapture.rejection(async () => await harness.wiring.lifecycle.lock(context));

        expect(sent.response.status).toBe(500);
        expect(ran).toBe(false);
        expect(failure).toBeInstanceOf(SessionNotStartedError);
        expect((failure as SessionNotStartedError).reason).toBe("no-session-middleware");
    });

    test("inside a database transaction the lock is refused with SessionInTransactionError, before the store is asked", async () =>
    {
        ensureTestLoggerBootstrapped();

        const fakeDatabase = FakeDatabase.create();

        try
        {
            const wiring = SessionTestWiring.create({ databaseManager: fakeDatabase.manager });
            const seeded = await wiring.withSession();
            const context = wiring.context(wiring.request("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader }));

            await wiring.lifecycle.start(context);

            const failure = await fakeDatabase.manager.connection().transaction(async () =>
            {
                return await FailureCapture.rejection(async () => await wiring.lifecycle.lock(context));
            });

            // `after-commit`: the check asks about no connection in
            // particular, so a transaction on any connection is one the
            // lock's write could not join.
            expect(failure).toBeInstanceOf(SessionInTransactionError);
            expect([(failure as SessionInTransactionError).operation, (failure as SessionInTransactionError).placement])
                .toEqual(["take a session's lock", "after-commit"]);
            expect(wiring.driver.callsOf("acquireLock")).toBe(0);
        }
        finally
        {
            await fakeDatabase.release();
        }
    });
});

describe("SessionLockMiddleware — releasing the lock", () =>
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

    test("a request that finishes releases its lease, and nothing is logged", async () =>
    {
        const { harness } = harnessWithLockedRoute(lockSettings(200));
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        await harness.send("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        expect(harness.wiring.driver.storedLease(seeded.record.id)).toEqual({ lockOwner: null, lockedUntil: null });
        expect(await recordsCapturedOnChannel(transport, "Session")).toEqual([]);
    });

    test("a request that outlived its lease, while another took it, releases nothing of the other's and logs a warning", async () =>
    {
        const harness = SessionKernelHarness.create(lockSettings(200));
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        harness.route("POST", "/cart/slow", async (context) =>
        {
            Clock.bind(new FrozenClock(SessionTestWiring.FROZEN_AT.plus({ milliseconds: harness.wiring.settings.lockLeaseMs + 1 })));
            await holdLockElsewhere(harness.wiring.driver, seeded, THE_NEXT_REQUEST);
            context.session.put(CartSession.note, "late");

            return context.response.json({ ok: true });
        }, { locked: true });

        const sent = await harness.send("/cart/slow", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(sent.response.status).toBe(200);
        expect(harness.wiring.driver.storedLease(seeded.record.id)?.lockOwner).toBe(THE_NEXT_REQUEST);
        expect(records.map((record) => [record.levelName, record.message.includes("longer than its session lock's lease")])).toEqual([["WARN", true]]);
        expect(records[0]?.context).toEqual({ method: "POST", path: "/cart/slow" });
    });

    test("a lease the row no longer shows as the request's is logged as a warning, even when the request's own clock says it has not run out", async () =>
    {
        const harness = SessionKernelHarness.create(lockSettings(200));
        const seeded = await harness.wiring.withSession();

        harness.route("POST", "/cart/slow", async (context) =>
        {
            // Another server, its clock ahead, found the lease lapsed and took it.
            Clock.bind(new FrozenClock(SessionTestWiring.FROZEN_AT.plus({ milliseconds: harness.wiring.settings.lockLeaseMs + 1 })));
            await holdLockElsewhere(harness.wiring.driver, seeded, A_REQUEST_ON_ANOTHER_SERVER);
            Clock.bind(new FrozenClock(SessionTestWiring.FROZEN_AT));

            return context.response.json({ ok: true });
        }, { locked: true });

        await harness.send("/cart/slow", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        expect(harness.wiring.driver.storedLease(seeded.record.id)?.lockOwner).toBe(A_REQUEST_ON_ANOTHER_SERVER);
        expect((await recordsCapturedOnChannel(transport, "Session")).map((record) => record.levelName)).toEqual(["WARN"]);
    });

    test("a request that outlived its lease with no one else taking it still releases it, and logs a warning", async () =>
    {
        const harness = SessionKernelHarness.create(lockSettings(200));
        const seeded = await harness.wiring.withSession();

        harness.route("POST", "/cart/slow", (context) =>
        {
            Clock.bind(new FrozenClock(SessionTestWiring.FROZEN_AT.plus({ milliseconds: harness.wiring.settings.lockLeaseMs + 1 })));

            return context.response.json({ ok: true });
        }, { locked: true });

        await harness.send("/cart/slow", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        expect(harness.wiring.driver.storedLease(seeded.record.id)).toEqual({ lockOwner: null, lockedUntil: null });
        expect((await recordsCapturedOnChannel(transport, "Session")).map((record) => record.levelName)).toEqual(["WARN"]);
    });

    test("a release that fails is logged as an error, and the response and the save stand", async () =>
    {
        const { harness } = harnessWithLockedRoute(lockSettings(200));
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        harness.wiring.driver.failNext("releaseLock", new Error("The store went away."));

        const sent = await harness.send("/cart/apply", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(sent.response.status).toBe(200);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)?.values).toEqual({ "cart.coupon": "SPRING", "cart.note": "applied" });
        expect(records.map((record) => [record.levelName, record.message.includes("could not be released"), record.context["error"]]))
            .toEqual([["ERROR", true, "The store went away."]]);
    });

    test("an invalidation deletes the locked row, and the release that finds no lease left logs nothing", async () =>
    {
        const harness = SessionKernelHarness.create(lockSettings(200));
        const seeded = await harness.wiring.withSession({ userId: 42 });

        harness.route("POST", "/sign-out", (context) =>
        {
            context.session.invalidate();

            return context.response.json({ ok: true });
        }, { locked: true });

        await harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(harness.wiring.driver.callsOf("releaseLock")).toBe(1);
        expect(await recordsCapturedOnChannel(transport, "Session")).toEqual([]);
    });
});
