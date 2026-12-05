import { describe, expect, test } from "bun:test";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import type { EventStreamWriter } from "@voltis/modules/Http/Streaming/EventStreamWriter";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { OpenedEventStream } from "@voltis/modules/Testing/Internal/Session/OpenedEventStream";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * The reader suites hold an event stream open with, as a browser's
 * `EventSource` does, to see what ended it and what it sent. These cases
 * run real streams through a `SessionKernelHarness` and pin what those
 * suites rely on: the first event's data is read back, a stream the
 * server ended is told apart from one still open, its last text is read
 * once it ends, a refused stream fails at once, and the teardown cancels
 * a stream a case left open, so its producer stops waiting.
 */

/** The abort signal the held stream's producer was given, read to see whether its stream was ended from outside. */
const heldStream: { signal: AbortSignal | null } = { signal: null };

/** Whether the held stream's producer was told its stream ended. Read through a call, so a case reads the value the producer left. */
function wasHeldStreamEnded(): boolean
{
    return heldStream.signal?.aborted === true;
}

/** Resolves once `signal` is aborted, which is how the server tells a producer its stream has ended. */
function untilAborted(signal: AbortSignal): Promise<void>
{
    return new Promise((resolve) =>
    {
        if (signal.aborted)
        {
            resolve();

            return;
        }

        signal.addEventListener("abort", () =>
        {
            resolve();
        }, { once: true });
    });
}

/** A stream that sends one greeting, then ends. */
function greetThenEnd(context: RouteContext): HttpResponse
{
    return context.response.eventStream(async (stream: EventStreamWriter) =>
    {
        await stream.send({ hello: "world" }, { event: "greeting" });
        stream.close();
    }, { heartbeatIntervalMs: 0 });
}

/** A stream that sends one greeting, then stays open until it is ended from outside. */
function greetThenHold(context: RouteContext): HttpResponse
{
    return context.response.eventStream(async (stream: EventStreamWriter) =>
    {
        heldStream.signal = stream.signal;

        await stream.send({ hello: "held" });
        await untilAborted(stream.signal);
    }, { heartbeatIntervalMs: 0 });
}

/** A stream that ends before it sends anything. */
function endAtOnce(context: RouteContext): HttpResponse
{
    return context.response.eventStream(async (stream: EventStreamWriter) =>
    {
        stream.close();
    }, { heartbeatIntervalMs: 0 });
}

/** A harness with the streams these cases open, and a route that answers with no stream. */
function harnessWithStreams(): SessionKernelHarness
{
    const harness = SessionKernelHarness.create();

    harness.route("GET", "/greet", greetThenEnd);
    harness.route("GET", "/held", greetThenHold);
    harness.route("GET", "/empty", endAtOnce);
    harness.route("GET", "/refused", (context) => context.response.json({ error: "none here" }, HttpStatus.NOT_FOUND));

    return harness;
}

describe("OpenedEventStream", () =>
{
    SessionTestWiring.installIsolation();
    OpenedEventStream.installTeardown();

    test("firstEventData() reads the first event's data as JSON, and ending() reads the rest of a stream its producer ended", async () =>
    {
        const stream = OpenedEventStream.over(await harnessWithStreams().send("/greet"));

        expect(await stream.firstEventData<{ readonly hello: string }>()).toEqual({ hello: "world" });
        expect(await stream.ending()).toEqual({ text: "", closedCleanly: true });
        expect(stream.isEnded).toBe(true);
    });

    test("a stream whose producer is still waiting is not ended, and the teardown's cancel ends it, so its producer stops waiting", async () =>
    {
        heldStream.signal = null;

        const stream = OpenedEventStream.over(await harnessWithStreams().send("/held"));

        expect(await stream.firstEventData<{ readonly hello: string }>()).toEqual({ hello: "held" });
        expect(stream.isEnded).toBe(false);

        await OpenedEventStream.closeEveryStream();

        expect(wasHeldStreamEnded()).toBe(true);
    });

    test("firstEventData() fails naming the cause when the stream ended before any event", async () =>
    {
        const stream = OpenedEventStream.over(await harnessWithStreams().send("/empty"));
        const failure = await FailureCapture.rejection(async () => await stream.firstEventData(), Error);

        expect(failure.message).toBe("The stream ended before its producer sent an event.");
    });

    test("over() refuses an answer other than a 200, naming the path and the status", async () =>
    {
        const sent = await harnessWithStreams().send("/refused");

        expect(() => OpenedEventStream.over(sent)).toThrow("The stream at /refused was answered with 404.");
    });

    test("cookieHeader is the Cookie header the stream's request carried, or null when it carried none", async () =>
    {
        const harness = harnessWithStreams();
        const withCookie = OpenedEventStream.over(await harness.send("/greet", { cookieHeader: "user_session=abc" }));
        const withoutCookie = OpenedEventStream.over(await harness.send("/greet"));

        expect(withCookie.cookieHeader).toBe("user_session=abc");
        expect(withoutCookie.cookieHeader).toBeNull();
    });
});
