import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Context } from "@voltis/modules/Http/Context";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionUnavailableError } from "@voltis/modules/Http/Session/Errors/SessionUnavailableError";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { CsrfTokenMask } from "@voltis/modules/Session/Csrf/CsrfTokenMask";
import { CsrfTokenNames } from "@voltis/modules/Session/Csrf/CsrfTokenNames";
import { SessionClosedError } from "@voltis/modules/Session/Errors/SessionClosedError";
import { SessionNotStartedError } from "@voltis/modules/Session/Errors/SessionNotStartedError";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import type { SessionFinaliseReport } from "@voltis/modules/Session/Types/SessionFinaliseReport";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SeededSession } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * Finalising a request's session, through the real kernel: the one save
 * a request makes, the cookie its response carries for it, the CSRF
 * token it hands the page, what another framework module's listener is
 * told of the save, and what happens when the save fails, the request
 * is aborted, or the session's ID was changed by another request while
 * this one ran.
 *
 * The save happens on the error path as on the success path, so a thrown
 * error never loses what the request changed. A response that carries
 * the session cookie can never be stored by any cache, and an aborted
 * request saves nothing, since whoever made it may never hold the cookie
 * a save would need them to hold. The CSRF token goes only to the
 * application's own pages, only when the store holds the token the
 * response would carry, and in a new disguise each time, on a response
 * no shared cache may store, whatever cache headers the route set.
 */

const CartSession = SessionSchema.define("cart", { coupon: SessionSchema.value<string>() });

/** How the route ends after it has done what the case asks of the session. */
type ResponsePath = {
    readonly label: string;
    readonly status: number;
    readonly answer: (context: RouteContext) => HttpResponse;
};

const RESPONSE_PATHS: readonly ResponsePath[] = [
    {
        label: "a completed response",
        status: 200,
        answer: (context) => context.response.json({ ok: true }),
    },
    {
        label: "an error the handler threw",
        status: 404,
        answer: () =>
        {
            throw new NotFoundException("No such cart.");
        },
    },
    {
        label: "a streamed response",
        status: 200,
        answer: (context) => context.response.stream(async (stream) =>
        {
            await stream.write("chunk");
        }),
    },
];

/** What the response carries for the session after a save. */
type SessionCookieOutcome = "none" | "issued" | "expired";

/** One thing a request does to its session, with the write and the cookie it leads to. */
type SessionAction = {
    readonly label: string;

    /** Whether the request presents a stored session, and how old its last activity is. */
    readonly presents: "nothing" | "fresh session" | "session due a touch";

    readonly act: (session: RequestSession) => void;

    /** The driver's write verbs the request leads to, in order. */
    readonly writes: readonly string[];

    readonly cookie: SessionCookieOutcome;

    /** What the store holds afterwards, given the session the request presented, if any. */
    readonly expectStored: (stored: readonly SessionRecord[], seeded: SeededSession | null) => void;
};

const SESSION_ACTIONS: readonly SessionAction[] = [
    {
        label: "reads and changes nothing",
        presents: "fresh session",
        act: (session) =>
        {
            session.get(CartSession.coupon);
        },
        writes: [],
        cookie: "none",
        expectStored: (stored, seeded) => expect(stored).toEqual([presented(seeded).record]),
    },
    {
        label: "writes a value with no session yet",
        presents: "nothing",
        act: (session) => session.put(CartSession.coupon, "SPRING"),
        writes: ["create"],
        cookie: "issued",
        expectStored: (stored) => expect(stored.map((record) => record.values)).toEqual([{ "cart.coupon": "SPRING" }]),
    },
    {
        label: "writes a value to its stored session",
        presents: "fresh session",
        act: (session) => session.put(CartSession.coupon, "SPRING"),
        writes: ["save"],
        cookie: "none",
        expectStored: (stored, seeded) =>
        {
            const { record } = presented(seeded);

            expect(stored.map((storedRecord) => [storedRecord.id, storedRecord.tokenHash, storedRecord.values])).toEqual([
                [record.id, record.tokenHash, { "cart.coupon": "SPRING", "notice.status": "Saved" }],
            ]);
        },
    },
    {
        label: "regenerates its stored session's ID",
        presents: "fresh session",
        act: (session) => session.regenerate(),
        writes: ["save"],
        cookie: "issued",
        expectStored: (stored, seeded) =>
        {
            const { record } = presented(seeded);

            expect(stored.map((storedRecord) => storedRecord.id)).toEqual([record.id]);
            expect(stored[0]?.tokenHash).not.toBe(record.tokenHash);
            expect(stored[0]?.values).toEqual(record.values);
        },
    },
    {
        label: "invalidates its stored session",
        presents: "fresh session",
        act: (session) => session.invalidate(),
        writes: ["deleteById"],
        cookie: "expired",
        expectStored: (stored) => expect(stored).toEqual([]),
    },
    {
        label: "invalidates its stored session, then writes a value",
        presents: "fresh session",
        act: (session) =>
        {
            session.invalidate();
            session.put(CartSession.coupon, "SPRING");
        },
        writes: ["deleteById", "create"],
        cookie: "issued",
        expectStored: (stored, seeded) =>
        {
            expect(stored.map((storedRecord) => [storedRecord.userId, storedRecord.values])).toEqual([[null, { "cart.coupon": "SPRING" }]]);
            expect(stored[0]?.id).not.toBe(presented(seeded).record.id);
        },
    },
    {
        label: "only reads a stored session whose activity is due to be written",
        presents: "session due a touch",
        act: (session) =>
        {
            session.get(CartSession.coupon);
        },
        writes: ["touch"],
        cookie: "none",
        expectStored: (stored, seeded) =>
        {
            const { record } = presented(seeded);

            expect(stored.map((storedRecord) => [storedRecord.id, storedRecord.tokenHash, storedRecord.values])).toEqual([
                [record.id, record.tokenHash, record.values],
            ]);
            expect(stored[0]?.lastActivityAt.equals(Clock.now())).toBe(true);
        },
    },
];

/** The session a case presented, for an action that presents one. */
function presented(seeded: SeededSession | null): SeededSession
{
    if (seeded === null)
    {
        throw new Error("The action presents a stored session, but none was seeded.");
    }

    return seeded;
}

/** The driver's calls that write, in order, leaving out the lookups and readiness checks. */
function writesMadeBy(harness: SessionKernelHarness): readonly string[]
{
    return harness.wiring.driver.calls.map((call) => call.verb).filter((verb) => verb !== "find" && verb !== "requireReady");
}

/** What a response's session `Set-Cookie` says: none, a new ID, or that the browser should drop its cookie. */
function sessionCookieOutcomeOf(sent: SentRequest): SessionCookieOutcome
{
    if (sent.sessionSetCookie === null)
    {
        return "none";
    }

    return /;\s*max-age=0(;|$)/iu.test(sent.sessionSetCookie) ? "expired" : "issued";
}

/** Reads a response's body to its end, so a streamed body has finished before the case looks. */
async function settled(sent: SentRequest): Promise<SentRequest>
{
    await sent.response.text();

    return sent;
}

/** The session the request presents for `action`, seeded in the harness's store, or `null` for none. */
async function seedFor(harness: SessionKernelHarness, action: SessionAction): Promise<SeededSession | null>
{
    if (action.presents === "nothing")
    {
        return null;
    }

    const lastActivityAt = action.presents === "session due a touch"
        ? Clock.now().minus({ milliseconds: harness.wiring.settings.activityRenewalIntervalMs })
        : Clock.now();

    return await harness.wiring.withSession({ values: { "notice.status": "Saved" }, lastActivityAt: lastActivityAt });
}

/** Every message and context the records carry, as one string a case searches. */
function textOfRecords(records: readonly LogRecord[]): string
{
    return JSON.stringify(records.map((record) => ({ message: record.message, context: record.context })));
}

/**
 * Ends the session of a route's request as a framework module does when
 * it judges the session out of date. A route's context is the request's
 * own `Context` object under a narrower type, and the lifecycle keys
 * each request's session by that object, so the cast changes nothing.
 */
function endSessionAsJudged(harness: SessionKernelHarness, context: RouteContext): void
{
    harness.wiring.lifecycle.invalidateUnlessReplacedOrLocked(context as unknown as Context);
}

/** A promise a case resolves by hand, to hold a request mid-flight while another runs. */
function gate(): { readonly opened: Promise<void>; readonly open: () => void }
{
    const { promise, resolve } = Promise.withResolvers<void>();

    return { opened: promise, open: () => resolve() };
}

describe("SessionFinalise — each action on each response path", () =>
{
    SessionTestWiring.installIsolation();

    for (const path of RESPONSE_PATHS)
    {
        for (const action of SESSION_ACTIONS)
        {
            test(`a request that ${action.label}, ending in ${path.label}: ${action.writes.join(" then ") || "no write"}, and ${action.cookie === "none" ? "no session cookie" : `the cookie ${action.cookie}`}`, async () =>
            {
                const harness = SessionKernelHarness.create();

                harness.route("GET", "/cart", (context) =>
                {
                    action.act(context.session);

                    return path.answer(context);
                });

                const seeded = await seedFor(harness, action);

                harness.wiring.driver.clearCalls();

                const sent = await settled(await harness.send("/cart", {
                    cookieHeader: seeded === null ? null : seeded.cookieHeader,
                    headers: { Accept: "application/json" },
                }));

                expect(sent.response.status).toBe(path.status);
                expect(writesMadeBy(harness)).toEqual(action.writes);
                expect(sessionCookieOutcomeOf(sent)).toBe(action.cookie);
                action.expectStored(harness.wiring.driver.storedRecords(), seeded);

                const cacheControl = sent.response.headers.get("Cache-Control") ?? "";

                if (action.cookie === "none")
                {
                    expect(cacheControl.startsWith("private")).toBe(true);
                }
                else
                {
                    expect(cacheControl).toBe("private, no-store");
                }

                expect(sent.response.headers.get("Vary")).toContain("Cookie");
            });
        }
    }

    test("a new ID's cookie loads the session it names, and the ID it replaced loads nothing", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });
        harness.route("GET", "/cart", (context) => context.response.json({ id: context.session.id }));

        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const browser = harness.browser();

        browser.cookieHeader = seeded.cookieHeader;
        await browser.send("/rotate", { method: "POST", headers: { Accept: "application/json" } });

        const withNewId = await browser.send("/cart", { headers: { Accept: "application/json" } });
        const withOldId = await harness.send("/cart", { cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        expect(browser.cookieHeader).not.toBe(seeded.cookieHeader);
        expect(await withNewId.response.json()).toEqual({ id: seeded.record.id });
        expect(await withOldId.response.json()).toEqual({ id: null });
        expect(harness.wiring.loadingOf(withOldId.context)).toEqual({ outcome: "none", reason: "unknown-id" });
    });

    test("a route with the session middleware whose handler never touches the session writes nothing and adds no Vary: Cookie", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("GET", "/about", (context) => context.response.json({ page: "about" }));

        const seeded = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ days: 1 }) });

        harness.wiring.driver.clearCalls();

        const sent = await harness.send("/about", { cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        expect(writesMadeBy(harness)).toEqual(["touch"]);
        expect(sent.response.headers.get("Vary") ?? "").not.toContain("Cookie");
        expect(sent.response.headers.get("Cache-Control")).toBe("private, no-cache");
    });

    test("Vary: Cookie is merged into a Vary the handler set, never replacing it", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("GET", "/cart", (context) =>
        {
            context.response.vary("Accept-Encoding");
            context.session.get(CartSession.coupon);

            return context.response.json({ ok: true });
        });

        const sent = await harness.send("/cart", { headers: { Accept: "application/json" } });

        expect(sent.response.headers.get("Vary")).toBe("Accept-Encoding, Cookie");
    });

    test("a response the handler declared public that carries the session cookie leaves as private, no-store", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");
            context.response.setHeader("Cache-Control", "public, max-age=600");

            return context.response.json({ ok: true });
        });

        const sent = await harness.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });

        expect(sent.sessionSetCookie).not.toBeNull();
        expect(sent.response.headers.get("Cache-Control")).toBe("private, no-store");
    });
});

describe("SessionFinalise — the activity write", () =>
{
    SessionTestWiring.installIsolation();

    test("one millisecond short of the renewal interval nothing is written; at the interval the activity is written", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("GET", "/cart", (context) => context.response.json({ coupon: context.session.get(CartSession.coupon) ?? null }));

        const intervalMs = harness.wiring.settings.activityRenewalIntervalMs;
        const recent = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ milliseconds: intervalMs - 1 }) });
        const due = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ milliseconds: intervalMs }) });

        harness.wiring.driver.clearCalls();
        await harness.send("/cart", { cookieHeader: recent.cookieHeader, headers: { Accept: "application/json" } });

        expect(writesMadeBy(harness)).toEqual([]);

        await harness.send("/cart", { cookieHeader: due.cookieHeader, headers: { Accept: "application/json" } });

        expect(writesMadeBy(harness)).toEqual(["touch"]);
        expect(harness.wiring.driver.storedRecord(due.record.id)?.lastActivityAt.equals(Clock.now())).toBe(true);
        expect(harness.wiring.driver.storedRecord(recent.record.id)?.lastActivityAt.equals(recent.record.lastActivityAt)).toBe(true);
    });

    test("a request that saves a change writes its activity in the same statement, never in a second one", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });

        const due = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ days: 1 }) });

        harness.wiring.driver.clearCalls();
        await harness.send("/cart/coupon", { method: "POST", cookieHeader: due.cookieHeader, headers: { Accept: "application/json" } });

        expect(writesMadeBy(harness)).toEqual(["save"]);
        expect(harness.wiring.driver.storedRecord(due.record.id)?.lastActivityAt.equals(Clock.now())).toBe(true);
    });
});

describe("SessionFinalise — once per request, and fenced on the ID it loaded", () =>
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

    test("finalising a request a second time saves nothing again and closes nothing twice", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });

        const sent = await harness.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });

        await harness.wiring.lifecycle.finalise(sent.context, "completed");
        await harness.wiring.lifecycle.finalise(sent.context, "failed");

        expect(writesMadeBy(harness)).toEqual(["create"]);
        expect(harness.wiring.driver.storedRecords()).toHaveLength(1);
    });

    test("a request whose session's ID was rotated while it ran writes nothing, sends no cookie and creates nothing", async () =>
    {
        const harness = SessionKernelHarness.create();
        const held = gate();
        const entered = gate();

        harness.route("POST", "/slow", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;
            context.session.put(CartSession.coupon, "LATE");

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/sign-in", (context) =>
        {
            context.session.attachUser(42);

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const slow = harness.send("/slow", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        await entered.opened;

        const signIn = await harness.send("/sign-in", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        held.open();

        const superseded = await slow;
        const stored = harness.wiring.driver.storedRecord(seeded.record.id);

        expect(signIn.sessionSetCookie).not.toBeNull();
        expect(superseded.response.status).toBe(200);
        expect(superseded.setCookies).toEqual([]);
        expect(stored === null ? null : SessionTestWiring.applicationValuesOf(stored)).toEqual({ "cart.coupon": "SPRING" });
        expect(stored?.userId).toBe(42);
        expect(harness.wiring.driver.storedRecords()).toHaveLength(1);
        expect(harness.wiring.driver.callsOf("create")).toBe(0);

        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(records.map((record) => [record.levelName, record.message.startsWith("A request's session changes were not saved")])).toEqual([["DEBUG", true]]);
        expect(textOfRecords(records)).not.toContain(seeded.record.tokenHash);
    });

    test("a session revoked while a request of it ran is never recreated by that request's save", async () =>
    {
        const harness = SessionKernelHarness.create();
        const held = gate();
        const entered = gate();

        harness.route("POST", "/slow", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;
            context.session.put(CartSession.coupon, "LATE");

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const slow = harness.send("/slow", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        await entered.opened;
        await harness.wiring.driver.deleteById(seeded.record.id);
        held.open();

        const revoked = await slow;

        expect(revoked.setCookies).toEqual([]);
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(harness.wiring.driver.callsOf("create")).toBe(0);
    });

    test("an invalidation made while another request rotates the ID still deletes the session, so a sign-out always ends it", async () =>
    {
        const harness = SessionKernelHarness.create();
        const held = gate();
        const entered = gate();

        harness.route("POST", "/sign-out", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;
            context.session.invalidate();

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const signOut = harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        await entered.opened;
        await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });
        held.open();

        const signedOut = await signOut;

        // The rotation gave the row a new ID, which the invalidation
        // never loaded. It deletes the row by its own id all the same,
        // and tells the browser to drop the cookie it holds.
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(signedOut.setCookies).toHaveLength(1);
        expect(signedOut.setCookies[0]).toContain("Max-Age=0");
    });

    test("an activity write that finds the ID already rotated writes nothing", async () =>
    {
        const harness = SessionKernelHarness.create();
        const held = gate();
        const entered = gate();

        harness.route("GET", "/slow", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ lastActivityAt: Clock.now().minus({ days: 1 }) });
        const slow = harness.send("/slow", { cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        await entered.opened;
        await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        const rotatedRecord = harness.wiring.driver.storedRecord(seeded.record.id);

        held.open();
        await slow;

        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toEqual(rotatedRecord);
    });
});

describe("SessionFinalise — a session ended over what the request read with it", () =>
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

    /**
     * A route that judges its session out of date once `held` opens,
     * as the Auth module's loader does for a session made before its
     * user was last signed out everywhere, and then writes a value.
     */
    function routeThatEndsItsSession(
        harness: SessionKernelHarness,
        entered: ReturnType<typeof gate>,
        held: ReturnType<typeof gate>,
        options: { readonly locked?: boolean } = {}
    ): void
    {
        harness.route("POST", "/judged-out-of-date", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;
            endSessionAsJudged(harness, context);
            context.session.put(CartSession.coupon, "WRITTEN-AFTER");

            return context.response.json({ ok: true });
        }, options);
    }

    test("the request sees an empty session at once: no id, no user and none of the values it loaded", async () =>
    {
        const harness = SessionKernelHarness.create();
        const seen: { id: string | null; userId: unknown; coupon: string | undefined }[] = [];

        harness.route("POST", "/judged-out-of-date", (context) =>
        {
            endSessionAsJudged(harness, context);
            seen.push({ id: context.session.id, userId: context.session.userId, coupon: context.session.get(CartSession.coupon) });

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });

        await harness.send("/judged-out-of-date", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        expect(seen).toEqual([{ id: null, userId: null, coupon: undefined }]);
    });

    test("a session still as the request loaded it is deleted, its cookie expired, and what was written afterwards starts a new session", async () =>
    {
        const harness = SessionKernelHarness.create();
        const entered = gate();
        const held = gate();

        routeThatEndsItsSession(harness, entered, held);
        held.open();

        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const sent = await harness.send("/judged-out-of-date", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });
        const stored = harness.wiring.driver.storedRecords();

        expect(writesMadeBy(harness)).toEqual(["deleteUnlessReplacedOrLocked", "create"]);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toBeNull();
        expect(stored).toHaveLength(1);
        expect(stored[0]?.userId).toBeNull();
        expect(stored[0] === undefined ? null : SessionTestWiring.applicationValuesOf(stored[0])).toEqual({ "cart.coupon": "WRITTEN-AFTER" });
        expect(sent.sessionSetCookie).not.toBeNull();
    });

    test("a session another request gave a new ID meanwhile is left, with no cookie sent and nothing the request wrote stored", async () =>
    {
        const harness = SessionKernelHarness.create();
        const entered = gate();
        const held = gate();

        routeThatEndsItsSession(harness, entered, held);
        harness.route("POST", "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const judged = harness.send("/judged-out-of-date", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        await entered.opened;

        const rotation = await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });
        const rotatedRecord = harness.wiring.driver.storedRecord(seeded.record.id);

        held.open();

        const left = await judged;

        // A sign-out would have deleted the row by its id. This ending
        // applies only to the session as the request loaded it, and the
        // other request's new ID is the browser's cookie now.
        expect(rotation.sessionSetCookie).not.toBeNull();
        expect(left.response.status).toBe(200);
        expect(left.setCookies).toEqual([]);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toEqual(rotatedRecord);
        expect(rotatedRecord?.userId).toBe(42);
        expect(harness.wiring.driver.storedRecords()).toHaveLength(1);
        expect(harness.wiring.driver.callsOf("create")).toBe(0);
        expect(harness.wiring.driver.callsOf("deleteById")).toBe(0);

        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(records.map((record) => [record.levelName, record.message.startsWith("A request's session was judged out of date and was not deleted")])).toEqual([["DEBUG", true]]);
        expect(textOfRecords(records)).not.toContain(seeded.record.tokenHash);
    });

    test("a session another request holds the lock of is left, and that request's save then stands", async () =>
    {
        const harness = SessionKernelHarness.create();
        const entered = gate();
        const held = gate();
        const lockTaken = gate();
        const lockHeld = gate();

        routeThatEndsItsSession(harness, entered, held);
        harness.route("POST", "/change-under-lock", async (context) =>
        {
            lockTaken.open();
            await lockHeld.opened;
            context.session.put(CartSession.coupon, "SAVED-UNDER-LOCK");
            context.session.regenerate();

            return context.response.json({ ok: true });
        }, { locked: true });

        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const underLock = harness.send("/change-under-lock", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        await lockTaken.opened;
        held.open();

        const left = await harness.send("/judged-out-of-date", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        // The row still holds the ID both requests loaded it by. Only
        // the other request's lock keeps this one from deleting it.
        expect(left.setCookies).toEqual([]);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)?.tokenHash).toBe(seeded.record.tokenHash);

        lockHeld.open();

        const saved = await underLock;
        const stored = harness.wiring.driver.storedRecord(seeded.record.id);

        expect(saved.sessionSetCookie).not.toBeNull();
        expect(stored?.userId).toBe(42);
        expect(stored === null ? null : SessionTestWiring.applicationValuesOf(stored)).toEqual({ "cart.coupon": "SAVED-UNDER-LOCK" });
        expect(harness.wiring.driver.storedRecords()).toHaveLength(1);
    });

    test("a request that holds the session's lock itself deletes the session it judged, since no other request is changing it", async () =>
    {
        const harness = SessionKernelHarness.create();
        const entered = gate();
        const held = gate();

        routeThatEndsItsSession(harness, entered, held, { locked: true });
        held.open();

        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const sent = await harness.send("/judged-out-of-date", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toBeNull();
        expect(sent.sessionSetCookie).not.toBeNull();
        expect(await recordsCapturedOnChannel(transport, "Session")).toEqual([]);
    });

    test("a sign-out in the same request, before or after, still deletes a session another request gave a new ID", async () =>
    {
        for (const order of ["sign-out first", "sign-out second"] as const)
        {
            const harness = SessionKernelHarness.create();
            const entered = gate();
            const held = gate();

            harness.route("POST", "/judged-and-signed-out", async (context) =>
            {
                context.session.get(CartSession.coupon);
                entered.open();
                await held.opened;

                if (order === "sign-out first")
                {
                    context.session.invalidate();
                    endSessionAsJudged(harness, context);
                }
                else
                {
                    endSessionAsJudged(harness, context);
                    context.session.invalidate();
                }

                return context.response.json({ ok: true });
            });
            harness.route("POST", "/rotate", (context) =>
            {
                context.session.regenerate();

                return context.response.json({ ok: true });
            });

            const seeded = await harness.wiring.withSession({ userId: 42 });
            const signOut = harness.send("/judged-and-signed-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });

            await entered.opened;
            await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });
            held.open();

            const signedOut = await signOut;

            expect(harness.wiring.driver.storedRecords()).toEqual([]);
            expect(signedOut.setCookies).toHaveLength(1);
            expect(signedOut.setCookies[0]).toContain("Max-Age=0");
        }
    });

    test("after the response is finalised it throws SessionClosedError, and on a route with no session it names the middleware", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("GET", "/with-session", (context) => context.response.json({ ok: true }));
        harness.plainRoute("GET", "/without-session", (context) =>
        {
            endSessionAsJudged(harness, context);

            return context.response.json({ ok: true });
        });

        const finalised = await harness.send("/with-session", { headers: { Accept: "application/json" } });
        const closedFailure = FailureCapture.thrown(
            () => harness.wiring.lifecycle.invalidateUnlessReplacedOrLocked(finalised.context),
            SessionClosedError
        );
        const withoutSession = await harness.send("/without-session", { headers: { Accept: "application/json" } });

        expect(closedFailure.message).toContain("invalidateUnlessReplacedOrLocked()");
        expect(withoutSession.response.status).toBe(500);
    });

    test("once the response is finalised, taking the session's lock throws SessionClosedError and leaves no lease on the stored session, so a call that locks first refuses before it writes", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("GET", "/with-session", (context) => context.response.json({ ok: true }));

        const seeded = await harness.wiring.withSession({ userId: 42 });
        const finalised = await harness.send("/with-session", { cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });
        const closedFailure = await FailureCapture.rejection(
            async () => await harness.wiring.lifecycle.lock(finalised.context),
            SessionClosedError
        );

        expect(closedFailure.message).toContain("lock()");
        expect(harness.wiring.driver.storedLease(seeded.record.id)).toEqual({ lockOwner: null, lockedUntil: null });
    });
});

describe("SessionFinalise — a save that fails", () =>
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

    test("on a completed request the response becomes a 500 with no session cookie, the failure is logged on HTTP, and the save is not tried again", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ saved: true });
        });
        harness.wiring.driver.failNext("create", new Error("The store refused the write."));

        const sent = await harness.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });
        const records = await recordsCapturedOnChannel(transport, "HTTP");

        expect(sent.response.status).toBe(500);
        expect(await sent.response.text()).not.toContain("saved");
        expect(sent.setCookies).toEqual([]);
        expect(harness.wiring.driver.callsOf("create")).toBe(1);
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(records.filter((record) => record.message.includes("could not be saved")).map((record) => [record.levelName, record.context["requestEnding"]]))
            .toEqual([["ERROR", "completed"]]);
    });

    test("on a request that had already failed the error response stands, with no session cookie, and the failure is logged", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            throw new NotFoundException("No such cart.");
        });
        harness.wiring.driver.failNext("create", new Error("The store refused the write."));

        const sent = await harness.send("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } });
        const records = await recordsCapturedOnChannel(transport, "HTTP");

        expect(sent.response.status).toBe(404);
        expect(sent.setCookies).toEqual([]);
        expect(records.filter((record) => record.message.includes("could not be saved")).map((record) => record.context["requestEnding"]))
            .toEqual(["failed"]);
    });

    test("an aborted request never reaches the store, so a store that would fail is never asked", async () =>
    {
        const harness = SessionKernelHarness.create();
        const broker = RequestAbortBroker.standalone();

        harness.route("POST", "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");
            broker.abortForClientDisconnect();

            return context.response.json({ ok: true });
        });
        harness.wiring.driver.failNext("create", new Error("The store refused the write."));

        const sent = await harness.send("/cart/coupon", { method: "POST", abortBroker: broker, headers: { Accept: "application/json" } });
        const records = await recordsCapturedOnChannel(transport, "HTTP");

        expect(harness.wiring.driver.callsOf("create")).toBe(0);
        expect(sent.setCookies).toEqual([]);
        expect(records.filter((record) => record.message.includes("could not be saved"))).toEqual([]);
    });
});

describe("SessionFinalise — a cookie flush that fails", () =>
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

    /** A route that rotates the session and queues a cookie the jar refuses: `__Host-` with a domain. */
    function harnessWithRefusedCookie(): SessionKernelHarness
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/sign-in", (context) =>
        {
            context.session.attachUser(42);
            context.response.cookie(Cookie.create("__Host-theme", "dark").domain("example.test"));

            return context.response.json({ ok: true });
        });
        harness.route("GET", "/me", (context) => context.response.json({ userId: context.session.userId }));

        return harness;
    }

    test("the 500 still carries the session's new cookie, since the save stood, and the browser reaches the signed-in session with it", async () =>
    {
        const harness = harnessWithRefusedCookie();
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const browser = harness.browser();

        browser.cookieHeader = seeded.cookieHeader;

        const signIn = await browser.send("/sign-in", { method: "POST", headers: { Accept: "application/json" } });
        const me = await browser.send("/me", { headers: { Accept: "application/json" } });

        expect(signIn.response.status).toBe(500);
        expect(signIn.setCookies.map((setCookie) => setCookie.split("=")[0])).toEqual(["user_session"]);
        expect(signIn.response.headers.get("Cache-Control")).toBe("private, no-store");
        expect(signIn.response.headers.get("Vary")).toContain("Cookie");
        expect(harness.wiring.driver.callsOf("save")).toBe(1);
        expect(await me.response.json()).toEqual({ userId: 42 });
    });

    test("when writing the session's cookie fails too, the 500 goes without it, both failures are logged, and the save still stands", async () =>
    {
        const harness = harnessWithRefusedCookie();
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        harness.wiring.cookieManager.flush = async () =>
        {
            throw new Error("The cookie jar could not write any cookie.");
        };

        const signIn = await harness.send("/sign-in", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json" } });
        const messages = (await recordsCapturedOnChannel(transport, "HTTP")).map((record) => record.message);

        expect(signIn.response.status).toBe(500);
        expect(signIn.setCookies).toEqual([]);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)?.userId).toBe(42);
        expect(messages.some((message) => message.startsWith("Cookie flush failed"))).toBe(true);
        expect(messages.some((message) => message.startsWith("The session's cookie could not be written after a cookie flush failure"))).toBe(true);
    });
});

describe("SessionFinalise — aborted requests", () =>
{
    SessionTestWiring.installIsolation();

    /** A locked route over a stored session whose handler writes, then does what `afterWrite` asks. */
    async function lockedHarness(afterWrite: (context: RouteContext, broker: RequestAbortBroker) => HttpResponse | Promise<HttpResponse>): Promise<{
        readonly harness: SessionKernelHarness;
        readonly seeded: SeededSession;
        readonly broker: RequestAbortBroker;
    }>
    {
        const harness = SessionKernelHarness.create();
        const broker = RequestAbortBroker.standalone();

        harness.route("POST", "/cart/coupon", async (context) =>
        {
            context.session.put(CartSession.coupon, "LATE");
            context.session.regenerate();

            return await afterWrite(context, broker);
        }, { locked: true });

        return { harness: harness, seeded: await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } }), broker: broker };
    }

    /** Asserts that the aborted request saved nothing, sent no session cookie, and gave its lock back. */
    function expectNothingSavedAndLockReleased(harness: SessionKernelHarness, seeded: SeededSession, sent: SentRequest): void
    {
        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toEqual(seeded.record);
        expect(writesMadeBy(harness)).toEqual(["acquireLock", "releaseLock"]);
        expect(harness.wiring.driver.storedLease(seeded.record.id)).toEqual({ lockOwner: null, lockedUntil: null });
        expect(sent.sessionSetCookie).toBeNull();
    }

    test("a handler that finishes normally after its client disconnected saves nothing and releases the lock", async () =>
    {
        const { harness, seeded, broker } = await lockedHarness((context, abortBroker) =>
        {
            abortBroker.abortForClientDisconnect();

            return context.response.json({ ok: true });
        });

        harness.wiring.driver.clearCalls();

        const sent = await harness.send("/cart/coupon", { method: "POST", cookieHeader: seeded.cookieHeader, abortBroker: broker, headers: { Accept: "application/json" } });

        expectNothingSavedAndLockReleased(harness, seeded, sent);
    });

    test("a handler that unwinds on the request's signal saves nothing and releases the lock", async () =>
    {
        const { harness, seeded, broker } = await lockedHarness((context, abortBroker) =>
        {
            abortBroker.abortForClientDisconnect();
            context.request.signal.throwIfAborted();

            return context.response.json({ ok: true });
        });

        harness.wiring.driver.clearCalls();

        const sent = await harness.send("/cart/coupon", { method: "POST", cookieHeader: seeded.cookieHeader, abortBroker: broker, headers: { Accept: "application/json" } });

        expectNothingSavedAndLockReleased(harness, seeded, sent);
    });

    test("a request whose handler unwinds on the server's drain answers 503, saves nothing and releases the lock", async () =>
    {
        const { harness, seeded, broker } = await lockedHarness((context, abortBroker) =>
        {
            abortBroker.abortForServerShutdown();
            context.request.signal.throwIfAborted();

            return context.response.json({ ok: true });
        });

        harness.wiring.driver.clearCalls();

        const sent = await harness.send("/cart/coupon", { method: "POST", cookieHeader: seeded.cookieHeader, abortBroker: broker, headers: { Accept: "application/json" } });

        expect(sent.response.status).toBe(503);
        expect(sent.response.headers.get("Retry-After")).not.toBeNull();
        expectNothingSavedAndLockReleased(harness, seeded, sent);
    });

    test("a handler that finishes normally once the drain has begun saves nothing and releases the lock", async () =>
    {
        const { harness, seeded, broker } = await lockedHarness((context, abortBroker) =>
        {
            abortBroker.abortForServerShutdown();

            return context.response.json({ ok: true });
        });

        harness.wiring.driver.clearCalls();

        const sent = await harness.send("/cart/coupon", { method: "POST", cookieHeader: seeded.cookieHeader, abortBroker: broker, headers: { Accept: "application/json" } });

        expectNothingSavedAndLockReleased(harness, seeded, sent);
    });

    test("a request aborted before it was dispatched never runs its handler and writes nothing", async () =>
    {
        const { harness, seeded, broker } = await lockedHarness((context) => context.response.json({ ok: true }));

        broker.abortForClientDisconnect();
        harness.wiring.driver.clearCalls();

        const sent = await harness.send("/cart/coupon", { method: "POST", cookieHeader: seeded.cookieHeader, abortBroker: broker, headers: { Accept: "application/json" } });

        expect(writesMadeBy(harness)).toEqual([]);
        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toEqual(seeded.record);
        expect(sent.sessionSetCookie).toBeNull();
    });
});

describe("SessionFinalise — the session is closed once the response is finalised", () =>
{
    SessionTestWiring.installIsolation();

    test("a stream's producer that uses the session meets SessionClosedError naming the member, and the request's save stands", async () =>
    {
        const harness = SessionKernelHarness.create();
        const metInProducer: unknown[] = [];

        harness.route("POST", "/export", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.stream(async (stream) =>
            {
                try
                {
                    context.session.put(CartSession.coupon, "TOO LATE");
                }
                catch (closedError)
                {
                    metInProducer.push(closedError);
                }

                await stream.write("done");
            });
        });

        const sent = await settled(await harness.send("/export", { method: "POST", headers: { Accept: "application/json" } }));

        expect(sent.sessionSetCookie).not.toBeNull();
        expect(metInProducer).toHaveLength(1);
        expect(metInProducer[0]).toBeInstanceOf(SessionClosedError);
        expect((metInProducer[0] as SessionClosedError).member).toBe("put()");
        expect(harness.wiring.driver.storedRecords().map((record) => record.values)).toEqual([{ "cart.coupon": "SPRING" }]);
    });

    test("work that outlives the request meets SessionClosedError from a read as from a write", async () =>
    {
        const harness = SessionKernelHarness.create();
        let keptSession: RequestSession | null = null;

        harness.route("GET", "/cart", (context) =>
        {
            keptSession = context.session;
            keptSession.get(CartSession.coupon);

            return context.response.json({ ok: true });
        });

        await harness.send("/cart", { headers: { Accept: "application/json" } });

        const session = keptSession as RequestSession | null;
        const readFailure = FailureCapture.thrown(() => session?.get(CartSession.coupon));
        const writeFailure = FailureCapture.thrown(() => session?.put(CartSession.coupon, "LATE"));

        expect(readFailure).toBeInstanceOf(SessionClosedError);
        expect(writeFailure).toBeInstanceOf(SessionClosedError);
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
    });
});

describe("SessionFinalise — wiring errors", () =>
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

    test("a session started on a kernel built without the session binding is reported as never finalised when its request ends", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });
        harness.router.compile(harness.container);

        const kernelWithoutBinding = createTestHttpKernel(harness.router, harness.middlewareGlobalRegistry, null, {
            serviceContainer: harness.container,
            cookieManager: harness.wiring.cookieManager,
        });
        const context = harness.wiring.context(harness.wiring.request("/cart/coupon", { method: "POST", headers: { Accept: "application/json" } }));
        const response = await kernelWithoutBinding.handle(context);
        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(response.headers.getSetCookie()).toEqual([]);
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(records.map((record) => [record.levelName, record.message.includes("must be given the session binding")])).toEqual([["ERROR", true]]);
        expect(records[0]?.context).toEqual({ method: "POST", path: "/cart/coupon" });
    });

    test("context.session on a route without the session middleware throws SessionNotStartedError naming the middleware", async () =>
    {
        const harness = SessionKernelHarness.create();
        const met: unknown[] = [];

        harness.plainRoute("GET", "/plain", (context) =>
        {
            met.push(FailureCapture.thrown(() => context.session));

            return context.response.json({ ok: true });
        });

        await harness.send("/plain", { headers: { Accept: "application/json" } });

        expect(met[0]).toBeInstanceOf(SessionNotStartedError);
        expect((met[0] as SessionNotStartedError).reason).toBe("no-session-middleware");
        expect((met[0] as Error).message).toContain("SessionMiddleware from voltis/session");
    });

    test("with sessions turned off the middleware passes through, runs no query, and context.session names session.enabled", async () =>
    {
        const harness = SessionKernelHarness.create({ session: { enabled: false } });
        const met: unknown[] = [];

        harness.route("GET", "/cart", (context) =>
        {
            met.push(FailureCapture.thrown(() => context.session));

            return context.response.json({ ok: true });
        });

        const seededCookie = await harness.wiring.cookieHeaderFor(SessionToken.issue().id);
        const sent = await harness.send("/cart", { cookieHeader: seededCookie, headers: { Accept: "application/json" } });

        expect(sent.response.status).toBe(200);
        expect(harness.wiring.driver.calls).toEqual([]);
        expect(met[0]).toBeInstanceOf(SessionNotStartedError);
        expect((met[0] as SessionNotStartedError).reason).toBe("sessions-disabled");
        expect((met[0] as Error).message).toContain("session.enabled is false");
    });

    test("a context built with no session system throws SessionUnavailableError from context.session", () =>
    {
        const context = testContext(new Request("http://app.test/cart"));
        const failure = FailureCapture.thrown(() => context.session);

        expect(failure).toBeInstanceOf(SessionUnavailableError);
        expect((failure as SessionUnavailableError).code).toBe("http-session-unavailable");
    });
});

describe("SessionFinalise — the CSRF token on the response", () =>
{
    SessionTestWiring.installIsolation();

    /** A token in the stored token's shape: 43 characters of base64url. */
    const STORED_TOKEN = "E".repeat(43);

    /** What a browser sends with a request a page of the application made. */
    const FROM_OWN_PAGE = { "Accept": "application/json", "Sec-Fetch-Site": "same-origin" } as const;

    /** A harness whose routes read the session, write to it, and sign a user in, each as a page of an app would. */
    function harnessWithPageRoutes(): SessionKernelHarness
    {
        const harness = SessionKernelHarness.create();

        for (const method of ["GET", "POST"] as const)
        {
            harness.route(method, "/page", (context) =>
            {
                context.session.get(CartSession.coupon);

                return context.response.json({ ok: true });
            });
        }

        harness.route("POST", "/form-token", (context) => context.response.json({ field: context.session.csrfToken() }));
        harness.route("POST", "/sign-in", (context) =>
        {
            context.session.attachUser(42);

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/sign-out", (context) =>
        {
            context.session.invalidate();

            return context.response.json({ ok: true });
        });

        return harness;
    }

    /** A stored session holding `STORED_TOKEN`, as one a page has already been given a token for. */
    async function sessionHoldingToken(harness: SessionKernelHarness): Promise<SeededSession>
    {
        return await harness.wiring.withSession({ userId: 42, values: { [SessionFrameworkKeys.CSRF_TOKEN]: STORED_TOKEN } });
    }

    function tokenHeaderOf(sent: SentRequest): string | null
    {
        return sent.response.headers.get(CsrfTokenNames.HEADER_NAME);
    }

    test.each([
        ["Sec-Fetch-Site: same-origin, a page of the app", { "Sec-Fetch-Site": "same-origin" }],
        ["Sec-Fetch-Site: none, the visitor acting directly", { "Sec-Fetch-Site": "none" }],
        ["an Origin that is app.url's, with no Sec-Fetch-Site", { "Origin": SessionKernelHarness.APPLICATION_URL }],
        ["neither header, as a client that is not a browser sends", {}],
        ["an Origin of null, with no Sec-Fetch-Site", { "Origin": "null" }],
    ])("a request with %s is sent the stored token in a disguise of its own, on a response no shared cache may store", async (_label, originHeaders) =>
    {
        const harness = harnessWithPageRoutes();
        const seeded = await sessionHoldingToken(harness);
        const sent = await harness.send("/page", { cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json", ...originHeaders } });
        const disguise = tokenHeaderOf(sent);

        expect(disguise).not.toBe(STORED_TOKEN);
        expect(disguise === null ? null : CsrfTokenMask.reveal(disguise)).toBe(STORED_TOKEN);
        expect(sent.response.headers.get("Cache-Control")).toContain("private");
        expect(sent.response.headers.get("Vary")).toContain("Cookie");
    });

    test.each([
        ["GET", "Sec-Fetch-Site: cross-site", { "Sec-Fetch-Site": "cross-site" }],
        ["POST", "Sec-Fetch-Site: cross-site", { "Sec-Fetch-Site": "cross-site" }],
        ["GET", "Sec-Fetch-Site: same-site, a sibling subdomain", { "Sec-Fetch-Site": "same-site" }],
        ["POST", "Sec-Fetch-Site: same-site, a sibling subdomain", { "Sec-Fetch-Site": "same-site" }],
        ["GET", "a Sec-Fetch-Site this code does not know", { "Sec-Fetch-Site": "same-planet" }],
        ["GET", "an Origin of another site, with no Sec-Fetch-Site", { "Origin": "https://evil.example" }],
        ["POST", "an Origin of another site, with no Sec-Fetch-Site", { "Origin": "https://evil.example" }],
        ["GET", "Sec-Fetch-Site: cross-site beside an Origin that is app.url's", { "Sec-Fetch-Site": "cross-site", "Origin": SessionKernelHarness.APPLICATION_URL }],
    ])("a %s from another site, %s, is never sent the token", async (method, _label, originHeaders) =>
    {
        const harness = harnessWithPageRoutes();
        const seeded = await sessionHoldingToken(harness);
        const sent = await harness.send("/page", { method: method, cookieHeader: seeded.cookieHeader, headers: { Accept: "application/json", ...originHeaders } });

        expect(sent.response.status).toBe(200);
        expect(tokenHeaderOf(sent)).toBeNull();
    });

    test("a route that never touches the session still hands its page the stored token, and the token alone makes the response private and varying on the cookie", async () =>
    {
        const harness = harnessWithPageRoutes();

        harness.route("GET", "/static-page", (context) => context.response.json({ ok: true }));

        const seeded = await sessionHoldingToken(harness);
        const sent = await harness.send("/static-page", { cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });
        const disguise = tokenHeaderOf(sent);

        expect(disguise === null ? null : CsrfTokenMask.reveal(disguise)).toBe(STORED_TOKEN);
        expect(sent.response.headers.get("Cache-Control")).toContain("private");
        expect(sent.response.headers.get("Vary")).toContain("Cookie");
    });

    test("a route that declares itself public and never touches the session is narrowed to private by the token alone, and the same route for a session with no token stays public", async () =>
    {
        const harness = harnessWithPageRoutes();

        // Declared public, a response is left as it is unless something
        // marks it as one visitor's: the private default for a response
        // with no Cache-Control of its own does not apply.
        harness.route("GET", "/public-page", (context) =>
        {
            context.response.setHeader("Cache-Control", "public, max-age=600");
            context.response.setHeader("CDN-Cache-Control", "max-age=600");

            return context.response.json({ ok: true });
        });

        const holdingToken = await sessionHoldingToken(harness);
        const holdingNoToken = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const sentTheToken = await harness.send("/public-page", { cookieHeader: holdingToken.cookieHeader, headers: FROM_OWN_PAGE });
        const sentNoToken = await harness.send("/public-page", { cookieHeader: holdingNoToken.cookieHeader, headers: FROM_OWN_PAGE });
        const disguise = tokenHeaderOf(sentTheToken);

        expect(disguise === null ? null : CsrfTokenMask.reveal(disguise)).toBe(STORED_TOKEN);
        expect(sentTheToken.response.headers.get("Cache-Control")).toBe("private, max-age=600");
        expect(sentTheToken.response.headers.get("CDN-Cache-Control")).toBeNull();
        expect(tokenHeaderOf(sentNoToken)).toBeNull();
        expect(sentNoToken.response.headers.get("Cache-Control")).toBe("public, max-age=600");
    });

    test("each response carries the token in a new disguise, so no two responses share the text, and every one reveals the one token", async () =>
    {
        const harness = harnessWithPageRoutes();
        const seeded = await sessionHoldingToken(harness);
        const disguises: (string | null)[] = [];

        for (let requestNumber = 0; requestNumber < 3; requestNumber += 1)
        {
            disguises.push(tokenHeaderOf(await harness.send("/page", { cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE })));
        }

        expect(new Set(disguises).size).toBe(3);
        expect(disguises.map((disguise) => disguise === null ? null : CsrfTokenMask.reveal(disguise))).toEqual([STORED_TOKEN, STORED_TOKEN, STORED_TOKEN]);
    });

    test("a session with values and no token gets no header, and no token is made or stored for one", async () =>
    {
        const harness = harnessWithPageRoutes();
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const sent = await harness.send("/page", { cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });

        expect(tokenHeaderOf(sent)).toBeNull();
        expect(harness.wiring.driver.storedRecord(seeded.record.id)).toEqual(seeded.record);
    });

    test("a visitor with no stored session gets no header, and no session is stored for them", async () =>
    {
        const harness = harnessWithPageRoutes();
        const sent = await harness.send("/page", { headers: FROM_OWN_PAGE });

        expect(tokenHeaderOf(sent)).toBeNull();
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
    });

    test("a request that makes the token for a guest stores the session, and its response carries the token it stored", async () =>
    {
        const harness = harnessWithPageRoutes();
        const sent = await harness.send("/form-token", { method: "POST", headers: FROM_OWN_PAGE });
        const stored = harness.wiring.driver.storedRecords();
        const storedToken = stored[0] === undefined ? null : SessionTestWiring.csrfTokenStoredIn(stored[0]);
        const disguise = tokenHeaderOf(sent);

        expect(storedToken).not.toBeNull();
        expect(disguise === null ? null : CsrfTokenMask.reveal(disguise)).toBe(storedToken);
    });

    test("a sign-in's response carries the new token its save stored, never the one the guest held", async () =>
    {
        const harness = harnessWithPageRoutes();
        const guest = await harness.wiring.withSession({ values: { [SessionFrameworkKeys.CSRF_TOKEN]: STORED_TOKEN } });
        const sent = await harness.send("/sign-in", { method: "POST", cookieHeader: guest.cookieHeader, headers: FROM_OWN_PAGE });
        const stored = harness.wiring.driver.storedRecord(guest.record.id);
        const storedToken = stored === null ? null : SessionTestWiring.csrfTokenStoredIn(stored);
        const disguise = tokenHeaderOf(sent);

        expect(storedToken).not.toBe(STORED_TOKEN);
        expect(disguise === null ? null : CsrfTokenMask.reveal(disguise)).toBe(storedToken);
    });

    test("a sign-out's response carries no token, since the session it held is gone", async () =>
    {
        const harness = harnessWithPageRoutes();
        const seeded = await sessionHoldingToken(harness);
        const sent = await harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });

        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(tokenHeaderOf(sent)).toBeNull();
    });

    test("a request whose save found the session's ID rotated by another request is sent no token: the store no longer holds the session it read", async () =>
    {
        const harness = harnessWithPageRoutes();
        const held = gate();
        const entered = gate();

        harness.route("POST", "/slow", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;
            context.session.put(CartSession.coupon, "LATE");

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });

        const seeded = await sessionHoldingToken(harness);
        const slow = harness.send("/slow", { method: "POST", cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });

        await entered.opened;

        const rotation = await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });

        held.open();

        expect(tokenHeaderOf(rotation)).not.toBeNull();
        expect(tokenHeaderOf(await slow)).toBeNull();
    });

    test("a request whose activity write found the session's ID rotated by another request is sent no token", async () =>
    {
        const harness = harnessWithPageRoutes();
        const held = gate();
        const entered = gate();

        harness.route("GET", "/slow-read", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({
            values: { [SessionFrameworkKeys.CSRF_TOKEN]: STORED_TOKEN },
            lastActivityAt: Clock.now().minus({ days: 1 }),
        });
        const slow = harness.send("/slow-read", { cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });

        await entered.opened;
        await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });
        held.open();

        const read = await slow;

        expect(harness.wiring.driver.callsOf("touch")).toBe(1);
        expect(tokenHeaderOf(read)).toBeNull();
    });

    test("a request whose session was judged out of date, and left to another request that rotated it, is sent no token", async () =>
    {
        const harness = harnessWithPageRoutes();
        const held = gate();
        const entered = gate();

        harness.route("POST", "/judged-out-of-date", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;
            endSessionAsJudged(harness, context);
            context.session.csrfToken();

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/rotate", (context) =>
        {
            context.session.regenerate();

            return context.response.json({ ok: true });
        });

        const seeded = await sessionHoldingToken(harness);
        const judged = harness.send("/judged-out-of-date", { method: "POST", cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });

        await entered.opened;
        await harness.send("/rotate", { method: "POST", cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });
        held.open();

        expect(tokenHeaderOf(await judged)).toBeNull();
        expect(harness.wiring.driver.callsOf("create")).toBe(0);
    });

    test("an aborted request, which saves nothing, is sent no token", async () =>
    {
        const harness = harnessWithPageRoutes();
        const broker = RequestAbortBroker.standalone();

        harness.route("POST", "/abandoned", (context) =>
        {
            context.session.get(CartSession.coupon);
            broker.abortForClientDisconnect();

            return context.response.json({ ok: true });
        });

        const seeded = await sessionHoldingToken(harness);
        const sent = await harness.send("/abandoned", { method: "POST", cookieHeader: seeded.cookieHeader, abortBroker: broker, headers: FROM_OWN_PAGE });

        expect(tokenHeaderOf(sent)).toBeNull();
    });

    test("a request whose save failed is answered with a 500 that carries no token", async () =>
    {
        const capture = installCapturingLogger();

        try
        {
            const harness = harnessWithPageRoutes();

            harness.wiring.driver.failNext("create", new Error("The store refused the write."));

            const sent = await harness.send("/form-token", { method: "POST", headers: FROM_OWN_PAGE });

            expect(sent.response.status).toBe(500);
            expect(tokenHeaderOf(sent)).toBeNull();
        }
        finally
        {
            capture.restore();
        }
    });

    test("finalised a second time for one request, after its response was reset, the header is back in another disguise of the same token, with Vary: Cookie", async () =>
    {
        const harness = harnessWithPageRoutes();
        const seeded = await sessionHoldingToken(harness);
        const sent = await harness.send("/page", { cookieHeader: seeded.cookieHeader, headers: FROM_OWN_PAGE });
        const firstDisguise = tokenHeaderOf(sent);

        sent.context.response.reset();
        await harness.wiring.lifecycle.finalise(sent.context, "completed");

        const secondDisguise = sent.context.response.headers.get(CsrfTokenNames.HEADER_NAME);

        expect(secondDisguise).not.toBeNull();
        expect(secondDisguise).not.toBe(firstDisguise);
        expect([firstDisguise, secondDisguise].map((disguise) => disguise === null ? null : CsrfTokenMask.reveal(disguise))).toEqual([STORED_TOKEN, STORED_TOKEN]);
        expect(sent.context.response.headers.get("Vary")).toContain("Cookie");
        expect(sent.context.response.isSharedCachingForbidden).toBe(true);
    });

    test("the 500 a failed cookie flush leads to, which the kernel finalises a second time, carries the token the save stored, private and varying on the cookie", async () =>
    {
        const capture = installCapturingLogger();

        try
        {
            const harness = harnessWithPageRoutes();

            harness.route("POST", "/sign-in-with-a-refused-cookie", (context) =>
            {
                context.session.attachUser(42);
                context.response.cookie(Cookie.create("__Host-theme", "dark").domain("example.test"));

                return context.response.json({ ok: true });
            });

            const guest = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
            const sent = await harness.send("/sign-in-with-a-refused-cookie", { method: "POST", cookieHeader: guest.cookieHeader, headers: FROM_OWN_PAGE });
            const stored = harness.wiring.driver.storedRecord(guest.record.id);
            const storedToken = stored === null ? null : SessionTestWiring.csrfTokenStoredIn(stored);
            const disguise = tokenHeaderOf(sent);

            expect(sent.response.status).toBe(500);
            expect(storedToken).not.toBeNull();
            expect(disguise === null ? null : CsrfTokenMask.reveal(disguise)).toBe(storedToken);
            expect(sent.response.headers.get("Cache-Control")).toBe("private, no-store");
            expect(sent.response.headers.get("Vary")).toContain("Cookie");
        }
        finally
        {
            capture.restore();
        }
    });
});

describe("SessionFinalise — what another framework module's listener is told", () =>
{
    SessionTestWiring.installIsolation();

    /** A harness whose lifecycle tells a listener of each request's save, recording each report. */
    function harnessReportingSaves(): { readonly harness: SessionKernelHarness; readonly reports: SessionFinaliseReport[] }
    {
        const harness = SessionKernelHarness.create();
        const reports: SessionFinaliseReport[] = [];

        harness.wiring.lifecycle.addFinaliseListener((report) =>
        {
            reports.push(report);
        });
        harness.route("GET", "/page", (context) =>
        {
            context.session.get(CartSession.coupon);

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/cart/coupon", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/sign-in", (context) =>
        {
            context.session.attachUser(42);

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/sign-out", (context) =>
        {
            context.session.invalidate();

            return context.response.json({ ok: true });
        });
        harness.route("POST", "/sign-out-and-note", (context) =>
        {
            context.session.invalidate();
            context.session.put(CartSession.coupon, "GUEST");

            return context.response.json({ ok: true });
        });

        return { harness: harness, reports: reports };
    }

    /** A report without its context, for comparing what the listener was told. */
    function withoutContext(report: SessionFinaliseReport | undefined): Omit<SessionFinaliseReport, "context"> | null
    {
        if (report === undefined)
        {
            return null;
        }

        return {
            loadedSessionId: report.loadedSessionId,
            storedSessionId: report.storedSessionId,
            userIdAtStart: report.userIdAtStart,
            userIdNow: report.userIdNow,
            save: report.save,
            endedSessionId: report.endedSessionId,
        };
    }

    const JSON_REQUEST = { Accept: "application/json" } as const;

    test("unchanged: a request that only read its session is reported with the session it loaded, its user before and after, and nothing ended", async () =>
    {
        const { harness, reports } = harnessReportingSaves();
        const seeded = await harness.wiring.withSession({ userId: 42 });
        const sent = await harness.send("/page", { cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        expect(reports).toHaveLength(1);
        expect(reports[0]?.context).toBe(sent.context);
        expect(withoutContext(reports[0])).toEqual({
            loadedSessionId: seeded.record.id,
            storedSessionId: seeded.record.id,
            userIdAtStart: 42,
            userIdNow: 42,
            save: "unchanged",
            endedSessionId: null,
        });
    });

    test("saved: a guest's first write is reported with no session loaded and the new session stored", async () =>
    {
        const { harness, reports } = harnessReportingSaves();

        await harness.send("/cart/coupon", { method: "POST", headers: JSON_REQUEST });

        expect(withoutContext(reports[0])).toEqual({
            loadedSessionId: null,
            storedSessionId: harness.wiring.driver.storedRecords()[0]?.id,
            userIdAtStart: null,
            userIdNow: null,
            save: "saved",
            endedSessionId: null,
        });
    });

    test("saved: a sign-in on a stored session is reported with the user it had and the user it has now", async () =>
    {
        const { harness, reports } = harnessReportingSaves();
        const guest = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        await harness.send("/sign-in", { method: "POST", cookieHeader: guest.cookieHeader, headers: JSON_REQUEST });

        expect(withoutContext(reports[0])).toEqual({
            loadedSessionId: guest.record.id,
            storedSessionId: guest.record.id,
            userIdAtStart: null,
            userIdNow: 42,
            save: "saved",
            endedSessionId: null,
        });
    });

    test("ended: a sign-out is reported with the session it ended, and no session stored", async () =>
    {
        const { harness, reports } = harnessReportingSaves();
        const seeded = await harness.wiring.withSession({ userId: 42 });

        await harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        expect(withoutContext(reports[0])).toEqual({
            loadedSessionId: seeded.record.id,
            storedSessionId: null,
            userIdAtStart: 42,
            userIdNow: null,
            save: "ended",
            endedSessionId: seeded.record.id,
        });
    });

    test("a sign-out followed by a write is reported saved, for the new session, and still names the session it ended", async () =>
    {
        const { harness, reports } = harnessReportingSaves();
        const seeded = await harness.wiring.withSession({ userId: 42 });

        await harness.send("/sign-out-and-note", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        const newSessionId = harness.wiring.driver.storedRecords()[0]?.id;

        expect(newSessionId).not.toBe(seeded.record.id);
        expect(withoutContext(reports[0])).toEqual({
            loadedSessionId: seeded.record.id,
            storedSessionId: newSessionId,
            userIdAtStart: 42,
            userIdNow: null,
            save: "saved",
            endedSessionId: seeded.record.id,
        });
    });

    test("superseded: a write that found the session's ID rotated by another request is reported with no session stored for it", async () =>
    {
        const { harness, reports } = harnessReportingSaves();
        const held = gate();
        const entered = gate();

        harness.route("POST", "/slow", async (context) =>
        {
            context.session.get(CartSession.coupon);
            entered.open();
            await held.opened;
            context.session.put(CartSession.coupon, "LATE");

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ userId: 42 });
        const slow = harness.send("/slow", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        await entered.opened;
        await harness.send("/sign-in", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        held.open();

        const superseded = await slow;
        const reportOfTheSlowRequest = reports.find((report) => report.context === superseded.context);

        expect(withoutContext(reportOfTheSlowRequest)).toEqual({
            loadedSessionId: seeded.record.id,
            storedSessionId: null,
            userIdAtStart: 42,
            userIdNow: 42,
            save: "superseded",
            endedSessionId: null,
        });
    });

    test("an aborted request, whose session is not saved, is not reported", async () =>
    {
        const { harness, reports } = harnessReportingSaves();
        const broker = RequestAbortBroker.standalone();

        harness.route("POST", "/abandoned", (context) =>
        {
            context.session.put(CartSession.coupon, "LATE");
            broker.abortForClientDisconnect();

            return context.response.json({ ok: true });
        });

        await harness.send("/abandoned", { method: "POST", abortBroker: broker, headers: JSON_REQUEST });

        expect(reports).toEqual([]);
    });

    test("a request the kernel finalises twice, after a cookie flush failed, is reported once", async () =>
    {
        const capture = installCapturingLogger();

        try
        {
            const { harness, reports } = harnessReportingSaves();

            harness.route("POST", "/sign-in-with-a-refused-cookie", (context) =>
            {
                context.session.attachUser(42);
                context.response.cookie(Cookie.create("__Host-theme", "dark").domain("example.test"));

                return context.response.json({ ok: true });
            });

            const sent = await harness.send("/sign-in-with-a-refused-cookie", { method: "POST", headers: JSON_REQUEST });

            expect(sent.response.status).toBe(500);
            expect(reports.map((report) => report.save)).toEqual(["saved"]);
        }
        finally
        {
            capture.restore();
        }
    });

    test("a listener that throws is logged on the Session channel and never read as a failed save: the next listener is told, and the response and its cookie stand", async () =>
    {
        const capture = installCapturingLogger();

        try
        {
            const { harness, reports } = harnessReportingSaves();

            harness.wiring.lifecycle.addFinaliseListener(() =>
            {
                throw new Error("the module's streams could not be registered");
            });

            const toldAfterTheFailure: string[] = [];

            harness.wiring.lifecycle.addFinaliseListener((report) =>
            {
                toldAfterTheFailure.push(report.save);
            });

            const sent = await harness.send("/cart/coupon", { method: "POST", headers: JSON_REQUEST });
            const records = await recordsCapturedOnChannel(capture.transport, "Session");

            expect(sent.response.status).toBe(200);
            expect(sent.sessionSetCookie).not.toBeNull();
            expect(harness.wiring.driver.storedRecords()).toHaveLength(1);
            expect(reports.map((report) => report.save)).toEqual(["saved"]);
            expect(toldAfterTheFailure).toEqual(["saved"]);
            expect(records.map((record) => [record.levelName, record.message.startsWith("A framework module's listener failed after a request's session was saved.")]))
                .toEqual([["ERROR", true]]);
            expect(records[0]?.context).toMatchObject({ method: "POST", path: "/cart/coupon", error: "the module's streams could not be registered" });
        }
        finally
        {
            capture.restore();
        }
    });
});
