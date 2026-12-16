import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { SessionToken } from "#voltis/modules/Session/Internal/SessionToken";
import { SessionSchema } from "#voltis/modules/Session/SessionSchema";
import type { SessionAbsenceReason } from "#voltis/modules/Session/Types/SessionLoading";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SentRequest } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * Starting a request's session, through the real kernel: which cookie
 * loads a stored session, and every way a request ends up with none.
 *
 * Only an ID the server issued names a session. A request with no usable
 * cookie runs no query, a cookie that names no live session is answered
 * with an empty session and no cookie sent to clear it, and nothing a
 * request sent is ever stored as an ID. A store that cannot be read
 * fails the request rather than reading as "no session", which would sign
 * the visitor out and start a new session over their own.
 */

const CartSession = SessionSchema.define("cart", { coupon: SessionSchema.value<string>() });

/** A harness with a route that reads the session and one that writes it. */
function harnessWithCartRoutes(): SessionKernelHarness
{
    const harness = SessionKernelHarness.create();

    harness.route("GET", "/cart", (context) =>
    {
        return context.response.json({ coupon: context.session.get(CartSession.coupon) ?? null, id: context.session.id });
    });
    harness.route("POST", "/cart/coupon", (context) =>
    {
        context.session.put(CartSession.coupon, "SPRING");

        return context.response.json({ ok: true });
    });

    return harness;
}

/** What a reading request answered, with the reason its session was absent. */
async function readThroughCart(harness: SessionKernelHarness, cookieHeader: string | null): Promise<{
    readonly sent: SentRequest;
    readonly body: unknown;
    readonly reason: SessionAbsenceReason | "loaded" | "not-started";
}>
{
    const sent = await harness.send("/cart", { cookieHeader: cookieHeader, headers: { Accept: "application/json" } });
    const loading = harness.wiring.loadingOf(sent.context);

    return {
        sent: sent,
        body: await sent.response.json(),
        reason: loading === null ? "not-started" : loading.outcome === "loaded" ? "loaded" : loading.reason,
    };
}

/** Every message and context the records carry, as one string a case searches for a secret. */
function textOfRecords(records: readonly LogRecord[]): string
{
    return JSON.stringify(records.map((record) => ({ message: record.message, context: record.context })));
}

type AbsenceScenario = {
    readonly title: string;
    readonly reason: SessionAbsenceReason;

    /** Whether the store is asked: only a cookie that decrypts to something shaped like an ID is looked up. */
    readonly lookups: number;

    /** The `Cookie` header the request sends, built over the harness's own wiring and store. */
    readonly cookieHeader: (harness: SessionKernelHarness) => Promise<string | null>;
};

const ABSENCE_SCENARIOS: readonly AbsenceScenario[] = [
    {
        title: "a request with no Cookie header",
        reason: "no-cookie",
        lookups: 0,
        cookieHeader: async () => null,
    },
    {
        title: "a request whose cookies include none with the session's exact name, only ones that start or end with it",
        reason: "no-cookie",
        lookups: 0,
        cookieHeader: async (harness) =>
        {
            const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
            const value = seeded.cookieHeader.slice("user_session=".length);

            return `theme=dark; user_session_old=${value}; old_user_session=${value}`;
        },
    },
    {
        title: "a request that sends two cookies with the session's name, both naming live sessions",
        reason: "duplicate-cookie",
        lookups: 0,
        cookieHeader: async (harness) =>
        {
            const first = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
            const second = await harness.wiring.withSession({ values: { "cart.coupon": "AUTUMN" } });

            return `${first.cookieHeader}; ${second.cookieHeader}`;
        },
    },
    {
        title: "a cookie whose value does not decrypt",
        reason: "unreadable-cookie",
        lookups: 0,
        cookieHeader: async () => "user_session=not-an-encrypted-value",
    },
    {
        title: "a live session's own ID sent unencrypted, as someone who learnt the ID would send it",
        reason: "unreadable-cookie",
        lookups: 0,
        cookieHeader: async (harness) =>
        {
            const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

            return `user_session=${seeded.cookieId}`;
        },
    },
    {
        title: "a live session's ID encrypted as the value of another cookie, then presented as the session's",
        reason: "unreadable-cookie",
        lookups: 0,
        cookieHeader: async (harness) =>
        {
            const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

            return await harness.wiring.cookieHeaderFor(seeded.cookieId, { encryptedUnderName: "theme" });
        },
    },
    {
        title: "a cookie that decrypts to something not shaped like an ID",
        reason: "malformed-id",
        lookups: 0,
        cookieHeader: async (harness) => await harness.wiring.cookieHeaderFor("not-an-id"),
    },
    {
        title: "a cookie carrying an ID shaped as the server's are, which the server never issued",
        reason: "unknown-id",
        lookups: 1,
        cookieHeader: async (harness) => await harness.wiring.cookieHeaderFor(SessionToken.issue().id),
    },
    {
        title: "a cookie naming a stored row that is outside its domain",
        reason: "unreadable-row",
        lookups: 1,
        cookieHeader: async (harness) =>
        {
            const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

            harness.wiring.driver.markUnreadable(seeded.record.id, "expires_at");

            return seeded.cookieHeader;
        },
    },
    {
        title: "a cookie naming a session whose absolute deadline is now",
        reason: "expired",
        lookups: 1,
        cookieHeader: async (harness) =>
        {
            return (await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" }, expiresAt: Clock.now() })).cookieHeader;
        },
    },
    {
        title: "a cookie naming a session unused for exactly the idle timeout",
        reason: "idle",
        lookups: 1,
        cookieHeader: async (harness) =>
        {
            const lastActivityAt = Clock.now().minus({ milliseconds: harness.wiring.settings.idleTimeoutMs });

            return (await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" }, lastActivityAt: lastActivityAt })).cookieHeader;
        },
    },
];

describe("SessionStart — the ways a request gets no session", () =>
{
    SessionTestWiring.installIsolation();

    for (const scenario of ABSENCE_SCENARIOS)
    {
        test(`${scenario.title}: the reason is ${scenario.reason}, the session reads empty, and no cookie is sent`, async () =>
        {
            const harness = harnessWithCartRoutes();
            const cookieHeader = await scenario.cookieHeader(harness);
            const storedBefore = harness.wiring.driver.storedRecords();

            harness.wiring.driver.clearCalls();

            const read = await readThroughCart(harness, cookieHeader);

            expect(read.reason).toBe(scenario.reason);
            expect(read.sent.response.status).toBe(200);
            expect(read.body).toEqual({ coupon: null, id: null });
            expect(harness.wiring.driver.callsOf("find")).toBe(scenario.lookups);
            expect(harness.wiring.driver.calls.map((call) => call.verb).filter((verb) => verb !== "find")).toEqual([]);
            expect(read.sent.setCookies).toEqual([]);
            expect(harness.wiring.driver.storedRecords()).toEqual(storedBefore);
        });
    }

    test("a live session loads by its cookie: its values and its row id", async () =>
    {
        const harness = harnessWithCartRoutes();
        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const read = await readThroughCart(harness, seeded.cookieHeader);

        expect(read.reason).toBe("loaded");
        expect(read.body).toEqual({ coupon: "SPRING", id: seeded.record.id });
        expect(read.sent.setCookies).toEqual([]);
    });

    test("an ID the server never issued is never adopted: a write on such a request stores a new session under a new ID", async () =>
    {
        const harness = harnessWithCartRoutes();
        const forged = SessionToken.issue();
        const browser = harness.browser();

        browser.cookieHeader = await harness.wiring.cookieHeaderFor(forged.id);

        const written = await browser.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });
        const stored = harness.wiring.driver.storedRecords();

        expect(harness.wiring.loadingOf(written.context)).toEqual({ outcome: "none", reason: "unknown-id" });
        expect(stored).toHaveLength(1);
        expect(stored[0]?.tokenHash).not.toBe(forged.hash);
        expect(written.sessionSetCookie).not.toBeNull();
        expect(written.sessionSetCookie).not.toContain(forged.id);

        const read = await readThroughCart(harness, browser.cookieHeader);

        expect(read.body).toEqual({ coupon: "SPRING", id: stored[0]?.id });
    });

    test("a write on a request whose session expired stores a new session, and leaves the expired row as it was", async () =>
    {
        const harness = harnessWithCartRoutes();
        const expired = await harness.wiring.withSession({ userId: 7, values: { "cart.coupon": "OLD" }, expiresAt: Clock.now() });
        const written = await harness.send("/cart/coupon", { method: "POST", cookieHeader: expired.cookieHeader, headers: { Accept: "application/json" } });
        const fresh = harness.wiring.driver.storedRecords().find((record) => record.id !== expired.record.id);

        expect(harness.wiring.loadingOf(written.context)).toEqual({ outcome: "none", reason: "expired" });
        expect(harness.wiring.driver.storedRecord(expired.record.id)).toEqual(expired.record);
        expect(fresh?.userId).toBeNull();
        expect(fresh?.values).toEqual({ "cart.coupon": "SPRING" });
        expect(fresh?.tokenHash).not.toBe(expired.record.tokenHash);
    });

    test("starting twice for one request looks the session up once and keeps the first session", async () =>
    {
        const wiring = SessionTestWiring.create();
        const seeded = await wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const context = wiring.context(wiring.request("/cart", { cookieHeader: seeded.cookieHeader }));

        await wiring.lifecycle.start(context);

        const firstSession = context.session;

        await wiring.lifecycle.start(context);

        expect(context.session).toBe(firstSession);
        expect(wiring.driver.callsOf("find")).toBe(1);
    });
});

describe("SessionStart — the two deadlines, judged by the application clock", () =>
{
    SessionTestWiring.installIsolation();

    test("one millisecond before its absolute deadline the session loads; at the deadline it is expired", async () =>
    {
        const harness = harnessWithCartRoutes();
        const beforeDeadline = await harness.wiring.withSession({ expiresAt: Clock.now().plus({ milliseconds: 1 }) });
        const atDeadline = await harness.wiring.withSession({ expiresAt: Clock.now() });

        expect((await readThroughCart(harness, beforeDeadline.cookieHeader)).reason).toBe("loaded");
        expect((await readThroughCart(harness, atDeadline.cookieHeader)).reason).toBe("expired");
    });

    test("a session unused for one millisecond less than the idle timeout loads; for the whole timeout it is idle", async () =>
    {
        const harness = harnessWithCartRoutes();
        const idleTimeoutMs = harness.wiring.settings.idleTimeoutMs;
        const almostIdle = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ milliseconds: idleTimeoutMs - 1 }) });
        const idle = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ milliseconds: idleTimeoutMs }) });

        expect((await readThroughCart(harness, almostIdle.cookieHeader)).reason).toBe("loaded");
        expect((await readThroughCart(harness, idle.cookieHeader)).reason).toBe("idle");
    });

    test("the absolute deadline wins over recent activity: a session used a moment ago is still expired at its deadline", async () =>
    {
        const harness = harnessWithCartRoutes();
        const expired = await harness.wiring.withSession({ lastActivityAt: Clock.now(), expiresAt: Clock.now() });

        expect((await readThroughCart(harness, expired.cookieHeader)).reason).toBe("expired");
    });

    test("the same cookie stops loading its session once the application clock passes either deadline", async () =>
    {
        const harness = harnessWithCartRoutes();
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        expect((await readThroughCart(harness, seeded.cookieHeader)).reason).toBe("loaded");

        Clock.bind(new FrozenClock(seeded.record.expiresAt));

        expect((await readThroughCart(harness, seeded.cookieHeader)).reason).toBe("expired");

        Clock.bind(new FrozenClock(SessionTestWiring.FROZEN_AT.plus({ milliseconds: harness.wiring.settings.idleTimeoutMs })));

        expect((await readThroughCart(harness, seeded.cookieHeader)).reason).toBe("idle");
    });

    test("shorter timeouts from the settings are the ones judged", async () =>
    {
        const harness = SessionKernelHarness.create({ session: { idleTimeout: Duration.ofMinutes(30), absoluteTimeout: Duration.ofHours(2) } });

        harness.route("GET", "/cart", (context) => context.response.json({ id: context.session.id }));

        const idle = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ minutes: 30 }) });
        const live = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ minutes: 29 }) });

        expect(harness.wiring.settings.idleTimeoutMs).toBe(30 * 60_000);
        expect((await readThroughCart(harness, idle.cookieHeader)).reason).toBe("idle");
        expect((await readThroughCart(harness, live.cookieHeader)).reason).toBe("loaded");
    });
});

describe("SessionStart — what is logged", () =>
{
    SessionTestWiring.installIsolation();

    let capture: ReturnType<typeof installCapturingLogger>;
    let transport: CapturingTransport;

    beforeEach(() =>
    {
        capture = installCapturingLogger();
        transport = capture.transport;
        getGlobalLogger().setLevel(LogLevel.DEBUG);
    });

    afterEach(() =>
    {
        capture.restore();
    });

    test("two cookies with the session's name are logged once at debug, naming the setting that usually causes it and no cookie value", async () =>
    {
        const harness = harnessWithCartRoutes();
        const first = await harness.wiring.withSession();
        const second = await harness.wiring.withSession();

        await readThroughCart(harness, `${first.cookieHeader}; ${second.cookieHeader}`);

        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(records.map((record) => record.levelName)).toEqual(["DEBUG"]);
        expect(records[0]?.message).toContain("session.cookie.path");
        expect(records[0]?.context).toEqual({ method: "GET", path: "/cart", cookiesWithName: 2 });

        for (const secret of [first.cookieId, second.cookieId, first.record.tokenHash, second.record.tokenHash])
        {
            expect(textOfRecords(records)).not.toContain(secret);
        }
    });

    test("a row outside its domain is logged once as a warning naming the field, and neither the ID nor its hash", async () =>
    {
        const harness = harnessWithCartRoutes();
        const seeded = await harness.wiring.withSession();

        harness.wiring.driver.markUnreadable(seeded.record.id, "user_id");
        await readThroughCart(harness, seeded.cookieHeader);

        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(records.map((record) => record.levelName)).toEqual(["WARN"]);
        expect(records[0]?.message).toContain("could not be read");
        expect(records[0]?.context).toEqual({ method: "GET", path: "/cart", field: "user_id" });
        expect(textOfRecords(records)).not.toContain(seeded.cookieId);
        expect(textOfRecords(records)).not.toContain(seeded.record.tokenHash);
    });

    test("every other reason for no session logs nothing on Session, since each is an ordinary visit", async () =>
    {
        for (const scenario of ABSENCE_SCENARIOS.filter((candidate) => candidate.reason !== "duplicate-cookie" && candidate.reason !== "unreadable-row"))
        {
            const harness = harnessWithCartRoutes();

            transport.clear();
            await readThroughCart(harness, await scenario.cookieHeader(harness));

            expect([scenario.title, await recordsCapturedOnChannel(transport, "Session")]).toEqual([scenario.title, []]);
        }
    });
});

describe("SessionStart — a store that cannot be read", () =>
{
    SessionTestWiring.installIsolation();

    test("a failed lookup fails the request with a 500: the handler never runs, nothing is created, and no cookie is sent", async () =>
    {
        const harness = SessionKernelHarness.create();
        let handlerRan = false;

        harness.route("POST", "/cart/coupon", (context) =>
        {
            handlerRan = true;
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "OLD" } });

        harness.wiring.driver.failNext("find", new Error("The connection to the store was refused."));

        const sent = await harness.send("/cart/coupon", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        expect(sent.response.status).toBe(500);
        expect(handlerRan).toBe(false);
        expect(harness.wiring.driver.callsOf("create")).toBe(0);
        expect(harness.wiring.driver.callsOf("save")).toBe(0);
        expect(harness.wiring.driver.storedRecords()).toEqual([seeded.record]);
        expect(sent.setCookies).toEqual([]);
        expect(await sent.response.text()).not.toContain("refused");
    });
});
