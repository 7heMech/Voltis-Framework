import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { SessionClosedError } from "@voltis/modules/Session/Errors/SessionClosedError";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { RequestSession } from "@voltis/modules/Session/RequestSession";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import type { LabelledReference } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionEventRecording } from "@voltis/modules/Testing/Internal/Session/SessionEventRecording";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * One request can never read, write or keep another request's session.
 * Requests of different visitors run at once in one process, so a
 * session that leaked between them would hand one visitor's sign-in, or
 * values, to another; a session kept after its request must refuse every
 * use; nothing the framework holds may keep a finished request's session
 * alive; and neither the ID in a visitor's cookie nor its hash may ever
 * leave the store except in that visitor's own `Set-Cookie`.
 */

const CartSession = SessionSchema.define("cart", {
    coupon: SessionSchema.value<string>(),
    note: SessionSchema.value<string>(),
});

const JSON_REQUEST = { Accept: "application/json" } as const;

/**
 * Every message and context the records carry, as one string a case
 * searches. Written by `Bun.inspect`, which reads every field as it is,
 * where `JSON.stringify` would call each instant's `toJSON()`.
 */
function textOfRecords(records: readonly LogRecord[]): string
{
    return Bun.inspect(records.map((record) => ({ channel: record.channel, message: record.message, context: record.context })), { depth: 20 });
}

/** A response's headers as text, leaving out only the session's own `Set-Cookie`. */
function headersBesidesTheSessionCookie(sent: SentRequest): string
{
    const lines: string[] = [];

    sent.response.headers.forEach((value, name) =>
    {
        if (name.toLowerCase() !== "set-cookie")
        {
            lines.push(`${name}: ${value}`);
        }
    });

    for (const setCookie of sent.setCookies)
    {
        if (setCookie !== sent.sessionSetCookie)
        {
            lines.push(`set-cookie: ${setCookie}`);
        }
    }

    return lines.join("\n");
}

/** Calls the member of a closed session named `memberName` as application code would, and gives what it threw. */
async function failureOfMember(session: RequestSession, memberName: string): Promise<unknown>
{
    const descriptor = Object.getOwnPropertyDescriptor(RequestSession.prototype, memberName);

    if (descriptor?.get !== undefined)
    {
        return FailureCapture.thrown(() => descriptor.get?.call(session));
    }

    const member = (session as unknown as Record<string, (...memberArguments: unknown[]) => unknown>)[memberName];

    return await FailureCapture.rejection(async () => await member?.call(session, CartSession.coupon, "LATE"));
}

/**
 * How long the collection case's probe waits for the earlier runs'
 * objects to go. After other suites have run requests, one of the runs
 * asked about can be the one that starts a JIT compilation of the
 * kernel's or the lifecycle's code, and a compilation holds that run's
 * objects until the compiler threads reach it, which can take longer
 * than the probe's own ten-second window though nothing leaked: the
 * case passed every time with the optimising compilers turned off
 * (BUN_JSC_useDFGJIT and BUN_JSC_useFTLJIT false) and failed with them
 * on. Thirty seconds is the window the job kernel's collection cases use
 * for the same hold; a leak still fails, once the window closes.
 */
const COLLECTION_WINDOW_MS = 30_000;

/**
 * Sends one request and reads its response to the end, handing nothing
 * back: the request, its context and its session are never held by the
 * caller's frame, where a compiled loop could keep them in a slot past
 * the iteration that used them.
 */
async function sendLettingGo(harness: SessionKernelHarness, path: string, cookieHeader: string | null): Promise<void>
{
    const sent = await harness.send(path, { method: "POST", cookieHeader: cookieHeader, headers: JSON_REQUEST });

    await sent.response.text();
}

describe("SessionRequestIsolation — requests in flight at once", () =>
{
    SessionTestWiring.installIsolation();

    test("interleaved requests of two visitors each read, write and save only their own session", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/cart/note", async (context) =>
        {
            const label = context.request.header("X-Label") ?? "";
            const coupon = context.session.get(CartSession.coupon) ?? null;

            await Bun.sleep(Number(label.split("-")[1]) % 3);
            context.session.put(CartSession.note, label);

            return context.response.json({ id: context.session.id, coupon: coupon, note: context.session.get(CartSession.note) ?? null });
        });

        const visitors = {
            ada: await harness.wiring.withSession({ userId: 1, values: { "cart.coupon": "ADA" } }),
            bob: await harness.wiring.withSession({ userId: 2, values: { "cart.coupon": "BOB" } }),
        };
        const sends = Array.from({ length: 20 }, (_, index) =>
        {
            const visitor = index % 2 === 0 ? "ada" : "bob";
            const label = `${visitor}-${index}`;

            return harness.send("/cart/note", {
                method: "POST",
                cookieHeader: visitors[visitor].cookieHeader,
                headers: { ...JSON_REQUEST, "X-Label": label },
            }).then(async (sent) => ({ visitor: visitor, label: label, body: await sent.response.json() }));
        });

        for (const answered of await Promise.all(sends))
        {
            const own = visitors[answered.visitor as keyof typeof visitors];

            expect(answered.body).toEqual({ id: own.record.id, coupon: own.record.values["cart.coupon"], note: answered.label });
        }

        for (const [visitor, seeded] of Object.entries(visitors))
        {
            const stored = harness.wiring.driver.storedRecord(seeded.record.id);

            expect([stored?.userId, stored?.values["cart.coupon"]]).toEqual([seeded.record.userId, seeded.record.values["cart.coupon"]]);
            expect(String(stored?.values["cart.note"]).startsWith(`${visitor}-`)).toBe(true);
        }
    });

    test("each request gets a session object of its own, even for the same cookie", async () =>
    {
        const harness = SessionKernelHarness.create();
        const handedOut: RequestSession[] = [];

        harness.route("GET", "/cart", (context) =>
        {
            handedOut.push(context.session);

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        await harness.send("/cart", { cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        await harness.send("/cart", { cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        expect(handedOut).toHaveLength(2);
        expect(handedOut[0]).not.toBe(handedOut[1]);
    });
});

describe("SessionRequestIsolation — a session kept past its request", () =>
{
    SessionTestWiring.installIsolation();

    test("every public member of a session kept after its response throws SessionClosedError naming that member", async () =>
    {
        const harness = SessionKernelHarness.create();
        let keptSession: RequestSession | null = null;

        harness.route("POST", "/cart/coupon", (context) =>
        {
            keptSession = context.session;
            context.session.attachUser(42);
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.json({ ok: true });
        });

        await harness.send("/cart/coupon", { method: "POST", headers: JSON_REQUEST });

        const session = keptSession as RequestSession | null;
        const memberNames = Object.getOwnPropertyNames(RequestSession.prototype).filter((name) => name !== "constructor");

        expect(session).not.toBeNull();
        expect(memberNames.length).toBeGreaterThan(20);

        for (const memberName of memberNames)
        {
            const failure = await failureOfMember(session as RequestSession, memberName);

            expect([memberName, failure instanceof SessionClosedError]).toEqual([memberName, true]);
            expect((failure as SessionClosedError).member.startsWith(memberName)).toBe(true);
        }

        expect(harness.wiring.driver.storedRecords().map((record) => [record.userId, record.values])).toEqual([[42, { "cart.coupon": "SPRING" }]]);
    });
});

describe("SessionRequestIsolation — nothing keeps a finished request's session", () =>
{
    SessionTestWiring.installIsolation();

    test("once a request has finished, its session and its context can be collected, whatever it did to its session", async () =>
    {
        const harness = SessionKernelHarness.create();
        const actions = ["read", "create", "rotate"] as const;
        const runReferences: LabelledReference[][] = [];
        let currentRun: LabelledReference[] = [];

        harness.route("POST", "/cart/:action", (context) =>
        {
            currentRun.push(GarbageCollectionProbe.labelled(`run ${runReferences.length}'s session`, context.session));
            currentRun.push(GarbageCollectionProbe.labelled(`run ${runReferences.length}'s context`, context));

            const action = context.request.params["action"];

            if (action === "create")
            {
                context.session.put(CartSession.coupon, "SPRING");
            }
            else if (action === "rotate")
            {
                context.session.regenerate();
            }
            else
            {
                context.session.get(CartSession.coupon);
            }

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        /** One request of each action, letting go of all three. */
        async function sendEveryAction(): Promise<void>
        {
            for (const action of actions)
            {
                await sendLettingGo(harness, `/cart/${action}`, action === "create" ? null : seeded.cookieHeader);
            }
        }

        for (let run = 0; run < 5; run += 1)
        {
            currentRun = [];

            await sendEveryAction();
            runReferences.push(currentRun);
        }

        currentRun = [];

        const stillHeld = await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runReferences, { withinMs: COLLECTION_WINDOW_MS });

        expect(stillHeld).toEqual([]);

        // Read after the collections, so each of them ran with what a leak would go through still held.
        expect(harness.kernel()).toBeDefined();
        expect(harness.wiring.lifecycle).toBeDefined();
        expect(harness.wiring.driver.storedRecords().length).toBeGreaterThan(1);
    }, COLLECTION_WINDOW_MS + 15_000);
});

describe("SessionRequestIsolation — the ID and its hash never leave the store", () =>
{
    SessionTestWiring.installIsolation();

    let capture: ReturnType<typeof installCapturingLogger>;
    let transport: CapturingTransport;
    let issueToken: typeof SessionToken.issue;

    beforeEach(() =>
    {
        capture = installCapturingLogger();
        transport = capture.transport;
        getGlobalLogger().setLevel(LogLevel.DEBUG);
        issueToken = SessionToken.issue;
    });

    afterEach(() =>
    {
        SessionToken.issue = issueToken;
        capture.restore();
    });

    test("across a full lifecycle, no log record, event, error, body, dump or header but the session's own Set-Cookie carries an ID or its hash", async () =>
    {
        const issuedIds: string[] = [];

        SessionToken.issue = () =>
        {
            const issued = issueToken.call(SessionToken);

            issuedIds.push(issued.id);

            return issued;
        };

        const recording = SessionEventRecording.create();
        const harness = SessionKernelHarness.create({ frameworkEvents: recording.frameworkEvents });
        const dumps: string[] = [];

        harness.route("POST", "/step/:step", async (context) =>
        {
            const step = context.request.params["step"];

            dumps.push(Bun.inspect(context.session), JSON.stringify(context.session), JSON.stringify(Object.keys(context.session)));

            if (step === "write" || step === "failing-save")
            {
                context.session.put(CartSession.coupon, `coupon for ${step}`);
            }
            else if (step === "sign-in")
            {
                context.session.attachUser(42);
            }
            else if (step === "rotate")
            {
                context.session.regenerate();
            }
            else if (step === "revoke-others")
            {
                await context.session.revokeOthers();
            }
            else if (step === "error")
            {
                context.session.put(CartSession.note, "before the error");

                throw new Error("The handler failed after writing the session.");
            }
            else if (step === "sign-out")
            {
                context.session.invalidate();
            }

            dumps.push(Bun.inspect(context.session));

            return context.response.json({ step: step, id: context.session.id, all: context.session.all() });
        });

        const otherDevice = await harness.wiring.withSession({ userId: 42 });
        const browser = harness.browser();
        const sentRequests: SentRequest[] = [];
        const bodies: string[] = [];

        for (const step of ["write", "write", "sign-in", "rotate", "revoke-others", "error", "failing-save", "sign-out"])
        {
            if (step === "failing-save")
            {
                harness.wiring.driver.failNext("save", new Error("The store refused the write."));
            }

            const sent = await browser.send(`/step/${step}`, { method: "POST", headers: JSON_REQUEST });

            sentRequests.push(sent);
            bodies.push(await sent.response.text());
        }

        await flushTestLogger();

        const seededIds = [otherDevice.cookieId];
        const ids = [...issuedIds, ...seededIds];
        const hashes = [
            ...ids.map((id) => (SessionToken.hashOf(id) as { readonly hash: string }).hash),
            otherDevice.record.tokenHash,
        ];
        const searched = {
            logs: textOfRecords(transport.records()),
            events: Bun.inspect(recording.recorder.events().map((event: DispatchableEvent) => ({ ...event })), { depth: 20 }),
            bodies: bodies.join("\n"),
            dumps: dumps.join("\n"),
            headers: sentRequests.map(headersBesidesTheSessionCookie).join("\n"),
        };

        expect(issuedIds.length).toBeGreaterThanOrEqual(3);
        expect(recording.recorder.events().length).toBeGreaterThanOrEqual(4);
        expect(transport.records().some((record) => record.channel === "HTTP")).toBe(true);

        for (const secret of [...ids, ...hashes])
        {
            for (const [place, text] of Object.entries(searched))
            {
                expect([place, text.includes(secret)]).toEqual([place, false]);
            }
        }
    });
});
