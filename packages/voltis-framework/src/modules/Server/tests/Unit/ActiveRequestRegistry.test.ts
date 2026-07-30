import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import type { StreamedResponseBody } from "@voltis/modules/Http/Streaming/StreamedResponseBody";
import { ActiveRequestRegistry } from "@voltis/modules/Server/ActiveRequestRegistry";

/**
 * `ActiveRequestRegistry` is the server's ledger of in-flight requests: the
 * fetch closure tracks every request at entry, the request's broker release
 * untracks it, and the graceful-shutdown drain fans out over what remains.
 *
 * These tests exercise the ledger in isolation — real
 * `RequestAbortBroker.standalone()` brokers (so the release-exactly-once
 * invariant the untracking leans on is genuine) paired with a stub streaming
 * engine that implements only the two members the registry ever touches.
 * What an engine's `endForServerShutdown()` does to the wire, and what
 * `abortForServerShutdown()` means to a handler, belong to those components'
 * own tests.
 */

type StubStreamEngineOptions = {
    /** Released when the engine ends — the real engine's terminal contract. */
    readonly releasesBrokerOnEnd?: RequestAbortBroker;
    /** Extra work performed inside the ending, for re-entrancy scenarios. */
    readonly runsOnEnd?: () => void;
    /** Thrown from the ending, to probe fan-out resilience. */
    readonly throwsOnEnd?: Error;
};

/**
 * A minimal stand-in for the streaming engine the registry attaches to an
 * entry. The registry reads `isEventStream` and calls
 * `endForServerShutdown()` and nothing else, so the stub implements exactly
 * that surface and counts the calls.
 *
 * `releasesBrokerOnEnd` mirrors the real engine's terminal contract — every
 * ending releases the request's broker exactly once — which is precisely what
 * mutates the ledger from inside a fan-out.
 */
class StubStreamEngine
{
    public endCallCount: number = 0;

    private readonly drivesEventStream: boolean;
    private readonly brokerReleasedOnEnd: RequestAbortBroker | null;
    private readonly extraWorkOnEnd: (() => void) | null;
    private readonly failureThrownOnEnd: Error | null;

    private constructor(drivesEventStream: boolean, options: StubStreamEngineOptions)
    {
        this.drivesEventStream = drivesEventStream;
        this.brokerReleasedOnEnd = options.releasesBrokerOnEnd ?? null;
        this.extraWorkOnEnd = options.runsOnEnd ?? null;
        this.failureThrownOnEnd = options.throwsOnEnd ?? null;
    }

    /** An open-ended server-sent event stream — the drain-start sweep's target. */
    public static eventStream(options: StubStreamEngineOptions = {}): StubStreamEngine
    {
        return new StubStreamEngine(true, options);
    }

    /** A finite stream (download, export) — left alone until the drain deadline. */
    public static finiteStream(options: StubStreamEngineOptions = {}): StubStreamEngine
    {
        return new StubStreamEngine(false, options);
    }

    public get isEventStream(): boolean
    {
        return this.drivesEventStream;
    }

    public endForServerShutdown(): void
    {
        this.endCallCount++;

        if (this.failureThrownOnEnd !== null)
        {
            throw this.failureThrownOnEnd;
        }

        this.extraWorkOnEnd?.();
        this.brokerReleasedOnEnd?.release();
    }
}

/**
 * The registry's parameter type is the real engine; the stub deliberately
 * implements only the two members it reads, so the cast is confined here.
 */
function asStreamingEngine(stub: StubStreamEngine): StreamedResponseBody
{
    return stub as unknown as StreamedResponseBody;
}

/**
 * Simulate a handler that unwinds the moment its signal fires: on abort the
 * request reaches its terminal state and the broker is released, which is how
 * an engineless entry leaves the ledger during the deadline fan-out.
 */
function releaseWhenAborted(broker: RequestAbortBroker): void
{
    broker.signal.addEventListener("abort", () =>
    {
        broker.release();
    });
}

let registry: ActiveRequestRegistry;

beforeEach(() => {
    registry = new ActiveRequestRegistry();
});

describe("ActiveRequestRegistry tracking — track() and release-driven untracking", () => {
    test("track() records one entry per distinct broker and size reflects every one of them", () => {
        registry.track(RequestAbortBroker.standalone());
        registry.track(RequestAbortBroker.standalone());
        registry.track(RequestAbortBroker.standalone());

        expect(registry.size).toBe(3);
    });

    test("tracking the same broker twice is a no-op — no duplicate entry and no second onRelease wiring", () => {
        const broker = RequestAbortBroker.standalone();
        const onReleaseSpy = spyOn(broker, "onRelease");

        registry.track(broker);
        registry.track(broker);

        // The Map would dedupe a second `set` on its own, so size alone cannot
        // tell the guard apart from its absence. The untracking wiring can:
        // without the guard the broker collects a second release listener.
        expect(onReleaseSpy).toHaveBeenCalledTimes(1);
        expect(registry.size).toBe(1);
    });

    test("re-tracking a broker that is already streaming keeps its engine attached — the guard never resets the entry to null", () => {
        const broker = RequestAbortBroker.standalone();
        const engine = StubStreamEngine.eventStream({ releasesBrokerOnEnd: broker });

        registry.track(broker);
        registry.markStreaming(broker, asStreamingEngine(engine));
        registry.track(broker);

        // Without the early return, the second track() would overwrite the
        // attached engine with null and the drain-start sweep would find
        // nothing to end.
        expect(registry.endEventStreamsForShutdown()).toBe(1);
        expect(engine.endCallCount).toBe(1);
    });

    test("releasing a tracked broker untracks it automatically — release-exactly-once is the untrack trigger", () => {
        const finishedBroker = RequestAbortBroker.standalone();
        const stillRunningBroker = RequestAbortBroker.standalone();

        registry.track(finishedBroker);
        registry.track(stillRunningBroker);
        expect(registry.size).toBe(2);

        finishedBroker.release();

        expect(registry.size).toBe(1);
        expect(registry.endAllForShutdown()).toBe(1);
        expect(stillRunningBroker.isAborted).toBe(true);
        expect(finishedBroker.isAborted).toBe(false);
    });

    test("releasing the same broker twice untracks it once and leaves the ledger stable at zero", () => {
        const broker = RequestAbortBroker.standalone();
        registry.track(broker);

        broker.release();
        broker.release();

        expect(registry.size).toBe(0);
    });

    test("tracking a broker that was already released leaves the ledger empty — onRelease fires immediately", () => {
        const broker = RequestAbortBroker.standalone();
        broker.release();

        registry.track(broker);

        expect(registry.size).toBe(0);
    });
});

describe("ActiveRequestRegistry.markStreaming — attaching the streaming engine", () => {
    test("markStreaming attaches the engine so the deadline fan-out terminates the request through it", () => {
        const broker = RequestAbortBroker.standalone();
        const engine = StubStreamEngine.finiteStream({ releasesBrokerOnEnd: broker });

        registry.track(broker);
        registry.markStreaming(broker, asStreamingEngine(engine));

        expect(registry.endAllForShutdown()).toBe(1);
        expect(engine.endCallCount).toBe(1);
    });

    test("markStreaming for a broker released before dispatch returned is skipped and does not resurrect the entry", () => {
        const broker = RequestAbortBroker.standalone();
        const engine = StubStreamEngine.finiteStream();

        registry.track(broker);
        broker.release();
        expect(registry.size).toBe(0);

        registry.markStreaming(broker, asStreamingEngine(engine));

        // Without the tracked-entry guard, the set() would put the released
        // request back on the ledger and the drain would try to end a stream
        // that already reached its terminal state.
        expect(registry.size).toBe(0);
        expect(registry.endAllForShutdown()).toBe(0);
        expect(engine.endCallCount).toBe(0);
    });

    test("markStreaming for a broker that was never tracked is skipped and adds nothing to the ledger", () => {
        const untrackedBroker = RequestAbortBroker.standalone();

        registry.markStreaming(untrackedBroker, asStreamingEngine(StubStreamEngine.eventStream()));

        expect(registry.size).toBe(0);
        expect(registry.endAllForShutdown()).toBe(0);
    });

    test("marking a tracked broker a second time replaces the engine — the latest attachment is the one ended", () => {
        const broker = RequestAbortBroker.standalone();
        const supersededEngine = StubStreamEngine.finiteStream();
        const currentEngine = StubStreamEngine.finiteStream({ releasesBrokerOnEnd: broker });

        registry.track(broker);
        registry.markStreaming(broker, asStreamingEngine(supersededEngine));
        registry.markStreaming(broker, asStreamingEngine(currentEngine));

        expect(registry.endAllForShutdown()).toBe(1);
        expect(currentEngine.endCallCount).toBe(1);
        expect(supersededEngine.endCallCount).toBe(0);
    });
});

describe("ActiveRequestRegistry.endEventStreamsForShutdown — the drain-start sweep", () => {
    test("ends only entries whose engine reports isEventStream, and returns how many it ended", () => {
        const firstEventStreamBroker = RequestAbortBroker.standalone();
        const secondEventStreamBroker = RequestAbortBroker.standalone();
        const downloadBroker = RequestAbortBroker.standalone();
        const bufferedBroker = RequestAbortBroker.standalone();

        const firstEventStream = StubStreamEngine.eventStream({ releasesBrokerOnEnd: firstEventStreamBroker });
        const secondEventStream = StubStreamEngine.eventStream({ releasesBrokerOnEnd: secondEventStreamBroker });
        const download = StubStreamEngine.finiteStream({ releasesBrokerOnEnd: downloadBroker });

        registry.track(firstEventStreamBroker);
        registry.markStreaming(firstEventStreamBroker, asStreamingEngine(firstEventStream));
        registry.track(downloadBroker);
        registry.markStreaming(downloadBroker, asStreamingEngine(download));
        registry.track(secondEventStreamBroker);
        registry.markStreaming(secondEventStreamBroker, asStreamingEngine(secondEventStream));
        registry.track(bufferedBroker);

        expect(registry.endEventStreamsForShutdown()).toBe(2);

        expect(firstEventStream.endCallCount).toBe(1);
        expect(secondEventStream.endCallCount).toBe(1);

        // The finite download and the still-buffering request keep their whole
        // drain budget — only open-ended event streams are cut short at the
        // start, because they would otherwise hold the graceful stop forever.
        expect(download.endCallCount).toBe(0);
        expect(bufferedBroker.isAborted).toBe(false);
        expect(registry.size).toBe(2);
    });

    test("returns 0 and touches nothing when no event stream is open", () => {
        const downloadBroker = RequestAbortBroker.standalone();
        const bufferedBroker = RequestAbortBroker.standalone();
        const download = StubStreamEngine.finiteStream({ releasesBrokerOnEnd: downloadBroker });

        registry.track(downloadBroker);
        registry.markStreaming(downloadBroker, asStreamingEngine(download));
        registry.track(bufferedBroker);

        expect(registry.endEventStreamsForShutdown()).toBe(0);
        expect(download.endCallCount).toBe(0);
        expect(bufferedBroker.isAborted).toBe(false);
        expect(registry.size).toBe(2);
    });

    test("a second sweep finds nothing left — the first sweep's endings released their brokers and untracked them", () => {
        const eventStreamBroker = RequestAbortBroker.standalone();
        const eventStream = StubStreamEngine.eventStream({ releasesBrokerOnEnd: eventStreamBroker });

        registry.track(eventStreamBroker);
        registry.markStreaming(eventStreamBroker, asStreamingEngine(eventStream));

        expect(registry.endEventStreamsForShutdown()).toBe(1);
        expect(registry.endEventStreamsForShutdown()).toBe(0);
        expect(eventStream.endCallCount).toBe(1);
    });

    test("returns 0 on an empty ledger and does not throw", () => {
        expect(() => registry.endEventStreamsForShutdown()).not.toThrow();
        expect(registry.endEventStreamsForShutdown()).toBe(0);
    });
});

describe("ActiveRequestRegistry.endAllForShutdown — the drain-deadline fan-out", () => {
    test("ends engine-backed entries through their engine and never aborts those brokers itself", () => {
        const broker = RequestAbortBroker.standalone();
        const engine = StubStreamEngine.finiteStream();

        registry.track(broker);
        registry.markStreaming(broker, asStreamingEngine(engine));

        expect(registry.endAllForShutdown()).toBe(1);
        expect(engine.endCallCount).toBe(1);

        // The engine owns the abort for a streaming request (it aborts the
        // same broker as part of its own terminal transition); the registry
        // taking a second route to it would be a duplicate authority.
        expect(broker.isAborted).toBe(false);
    });

    test("aborts engineless entries with the shared server-shutdown sentinel, not a client-disconnect reason", () => {
        const broker = RequestAbortBroker.standalone();
        registry.track(broker);

        expect(registry.endAllForShutdown()).toBe(1);

        expect(broker.isAborted).toBe(true);
        // Identity against the sentinel is the path-unique signal: a
        // disconnect abort is also an AbortError-named DOMException, so only
        // reference equality distinguishes the shutdown path from it.
        expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("ends event-stream and finite-stream engines alike — at the deadline the kind distinction belongs to the engine", () => {
        const eventStreamBroker = RequestAbortBroker.standalone();
        const downloadBroker = RequestAbortBroker.standalone();
        const eventStream = StubStreamEngine.eventStream({ releasesBrokerOnEnd: eventStreamBroker });
        const download = StubStreamEngine.finiteStream({ releasesBrokerOnEnd: downloadBroker });

        registry.track(eventStreamBroker);
        registry.markStreaming(eventStreamBroker, asStreamingEngine(eventStream));
        registry.track(downloadBroker);
        registry.markStreaming(downloadBroker, asStreamingEngine(download));

        expect(registry.endAllForShutdown()).toBe(2);
        expect(eventStream.endCallCount).toBe(1);
        expect(download.endCallCount).toBe(1);
    });

    test("returns the combined total across engine-backed and engineless entries", () => {
        const streamingBrokers = [RequestAbortBroker.standalone(), RequestAbortBroker.standalone()];
        const bufferedBrokers = [
            RequestAbortBroker.standalone(),
            RequestAbortBroker.standalone(),
            RequestAbortBroker.standalone(),
        ];

        for (const streamingBroker of streamingBrokers)
        {
            registry.track(streamingBroker);
            registry.markStreaming(
                streamingBroker,
                asStreamingEngine(StubStreamEngine.finiteStream({ releasesBrokerOnEnd: streamingBroker }))
            );
        }

        for (const bufferedBroker of bufferedBrokers)
        {
            registry.track(bufferedBroker);
        }

        expect(registry.endAllForShutdown()).toBe(5);
    });

    test("aborting an engineless entry does not untrack it — an unwinding handler releases, which is why the drain still sweeps with clear()", () => {
        const stubbornBroker = RequestAbortBroker.standalone();
        registry.track(stubbornBroker);

        expect(registry.endAllForShutdown()).toBe(1);

        // Abort is a signal, not a release: a handler that ignores its signal
        // keeps its entry on the ledger until clear() drops it.
        expect(registry.size).toBe(1);

        registry.clear();
        expect(registry.size).toBe(0);
    });

    test("returns 0 on an empty ledger and does not throw", () => {
        expect(() => registry.endAllForShutdown()).not.toThrow();
        expect(registry.endAllForShutdown()).toBe(0);
    });
});

describe("ActiveRequestRegistry fan-out iteration — the ledger mutates beneath every walk", () => {
    test("endEventStreamsForShutdown ends every event stream and empties the ledger when each ending untracks its own entry", () => {
        const eventStreams: StubStreamEngine[] = [];

        for (let streamIndex = 0; streamIndex < 5; streamIndex++)
        {
            const broker = RequestAbortBroker.standalone();
            const engine = StubStreamEngine.eventStream({ releasesBrokerOnEnd: broker });

            registry.track(broker);
            registry.markStreaming(broker, asStreamingEngine(engine));
            eventStreams.push(engine);
        }

        expect(registry.size).toBe(5);
        expect(registry.endEventStreamsForShutdown()).toBe(5);

        for (const eventStream of eventStreams)
        {
            expect(eventStream.endCallCount).toBe(1);
        }

        expect(registry.size).toBe(0);
    });

    test("endAllForShutdown acts on every entry and empties the ledger when all of them self-remove — engines release, aborted handlers unwind", () => {
        const engines: StubStreamEngine[] = [];
        const unwindingBrokers: RequestAbortBroker[] = [];

        for (let entryIndex = 0; entryIndex < 4; entryIndex++)
        {
            const streamingBroker = RequestAbortBroker.standalone();
            const engine = StubStreamEngine.finiteStream({ releasesBrokerOnEnd: streamingBroker });
            registry.track(streamingBroker);
            registry.markStreaming(streamingBroker, asStreamingEngine(engine));
            engines.push(engine);

            const bufferedBroker = RequestAbortBroker.standalone();
            releaseWhenAborted(bufferedBroker);
            registry.track(bufferedBroker);
            unwindingBrokers.push(bufferedBroker);
        }

        expect(registry.size).toBe(8);
        expect(registry.endAllForShutdown()).toBe(8);

        for (const engine of engines)
        {
            expect(engine.endCallCount).toBe(1);
        }

        for (const unwindingBroker of unwindingBrokers)
        {
            expect(unwindingBroker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
        }

        expect(registry.size).toBe(0);
    });

    test("a request tracked and marked from inside a sweep is not ended by that same sweep — the walk is bounded to the snapshot taken up front", () => {
        const arrivingBroker = RequestAbortBroker.standalone();
        const arrivingEngine = StubStreamEngine.eventStream({ releasesBrokerOnEnd: arrivingBroker });
        const inFlightBroker = RequestAbortBroker.standalone();
        const inFlightEngine = StubStreamEngine.eventStream({
            releasesBrokerOnEnd: inFlightBroker,
            runsOnEnd: () =>
            {
                registry.track(arrivingBroker);
                registry.markStreaming(arrivingBroker, asStreamingEngine(arrivingEngine));
            },
        });

        registry.track(inFlightBroker);
        registry.markStreaming(inFlightBroker, asStreamingEngine(inFlightEngine));

        // A live Map iterator walks into entries appended mid-loop; the
        // snapshot bounds the sweep to what was in flight when it began.
        expect(registry.endEventStreamsForShutdown()).toBe(1);
        expect(arrivingEngine.endCallCount).toBe(0);

        // The late arrival stays on the ledger for the deadline fan-out.
        expect(registry.size).toBe(1);
        expect(registry.endAllForShutdown()).toBe(1);
        expect(arrivingEngine.endCallCount).toBe(1);
    });

    test("endEventStreamsForShutdown still visits an event stream untracked ahead of the cursor — the snapshot walk skips nothing the ledger drops mid-iteration", () => {
        const laterBroker = RequestAbortBroker.standalone();
        const laterEventStream = StubStreamEngine.eventStream();
        const firstBroker = RequestAbortBroker.standalone();
        const firstEventStream = StubStreamEngine.eventStream({
            releasesBrokerOnEnd: firstBroker,
            runsOnEnd: () =>
            {
                // The later request reaches its own terminal state — and so
                // untracks — while the sweep is still walking towards it.
                laterBroker.release();
            },
        });

        registry.track(firstBroker);
        registry.markStreaming(firstBroker, asStreamingEngine(firstEventStream));
        registry.track(laterBroker);
        registry.markStreaming(laterBroker, asStreamingEngine(laterEventStream));

        // A live Map iterator would silently skip the entry deleted ahead of
        // its cursor. The snapshot ends it regardless: an engine's terminal
        // transition is idempotent, so a redundant ending costs nothing while
        // missing a genuinely open stream would hold the graceful stop open.
        expect(registry.endEventStreamsForShutdown()).toBe(2);
        expect(laterEventStream.endCallCount).toBe(1);
        expect(registry.size).toBe(0);
    });

    test("endAllForShutdown still acts on an entry untracked ahead of the cursor — its walk is over a snapshot too", () => {
        const laterBroker = RequestAbortBroker.standalone();
        const firstBroker = RequestAbortBroker.standalone();
        const firstEngine = StubStreamEngine.finiteStream({
            releasesBrokerOnEnd: firstBroker,
            runsOnEnd: () =>
            {
                laterBroker.release();
            },
        });

        registry.track(firstBroker);
        registry.markStreaming(firstBroker, asStreamingEngine(firstEngine));
        registry.track(laterBroker);

        expect(registry.endAllForShutdown()).toBe(2);
        expect(laterBroker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });
});

describe("ActiveRequestRegistry.clear — the post-drain memory sweep", () => {
    test("clear() empties the ledger", () => {
        registry.track(RequestAbortBroker.standalone());
        registry.track(RequestAbortBroker.standalone());
        expect(registry.size).toBe(2);

        registry.clear();

        expect(registry.size).toBe(0);
    });

    test("clear() drops entries without ending engines or aborting brokers — it releases references, it does not terminate", () => {
        const streamingBroker = RequestAbortBroker.standalone();
        const bufferedBroker = RequestAbortBroker.standalone();
        const engine = StubStreamEngine.eventStream({ releasesBrokerOnEnd: streamingBroker });

        registry.track(streamingBroker);
        registry.markStreaming(streamingBroker, asStreamingEngine(engine));
        registry.track(bufferedBroker);

        registry.clear();

        expect(registry.size).toBe(0);
        expect(engine.endCallCount).toBe(0);
        expect(streamingBroker.isAborted).toBe(false);
        expect(bufferedBroker.isAborted).toBe(false);
    });

    test("releasing a broker after clear() is harmless — its untracking listener finds no entry and the ledger stays empty", () => {
        const broker = RequestAbortBroker.standalone();
        registry.track(broker);
        registry.clear();

        expect(() => broker.release()).not.toThrow();
        expect(registry.size).toBe(0);
    });

    test("a broker re-tracked after clear() is untracked again by its release", () => {
        const broker = RequestAbortBroker.standalone();

        registry.track(broker);
        registry.clear();
        registry.track(broker);

        expect(registry.size).toBe(1);

        broker.release();

        expect(registry.size).toBe(0);
    });
});

describe("ActiveRequestRegistry under adversarial load and misbehaving engines", () => {
    test("a hundred entries that all self-remove during one fan-out are every one visited exactly once", () => {
        const engines: StubStreamEngine[] = [];

        for (let entryIndex = 0; entryIndex < 100; entryIndex++)
        {
            const broker = RequestAbortBroker.standalone();
            const engine = StubStreamEngine.eventStream({ releasesBrokerOnEnd: broker });

            registry.track(broker);
            registry.markStreaming(broker, asStreamingEngine(engine));
            engines.push(engine);
        }

        expect(registry.size).toBe(100);
        expect(registry.endEventStreamsForShutdown()).toBe(100);

        const endCallCounts = new Set(engines.map((engine) => engine.endCallCount));

        expect(endCallCounts).toEqual(new Set([1]));
        expect(registry.size).toBe(0);
    });

    test("an engine that throws from endForServerShutdown propagates out of endAllForShutdown and leaves later entries unvisited", () => {
        const explodingFailure = new Error("stub engine teardown failed");
        const explodingBroker = RequestAbortBroker.standalone();
        const laterBroker = RequestAbortBroker.standalone();
        const laterEngine = StubStreamEngine.finiteStream({ releasesBrokerOnEnd: laterBroker });

        // Map iteration is insertion-ordered, so the exploding engine is
        // reached first and the later entry is what proves the fan-out stopped.
        registry.track(explodingBroker);
        registry.markStreaming(
            explodingBroker,
            asStreamingEngine(StubStreamEngine.finiteStream({ throwsOnEnd: explodingFailure }))
        );
        registry.track(laterBroker);
        registry.markStreaming(laterBroker, asStreamingEngine(laterEngine));

        let caughtError: unknown = null;

        try
        {
            registry.endAllForShutdown();
        }
        catch (fanOutError)
        {
            caughtError = fanOutError;
        }

        // Identity, not just "it threw": this pins the engine's own failure
        // escaping unwrapped rather than any incidental error from the ledger.
        expect(caughtError).toBe(explodingFailure);
        expect(laterEngine.endCallCount).toBe(0);
        expect(laterBroker.isAborted).toBe(false);
    });

    test("an engine that throws from endForServerShutdown propagates out of endEventStreamsForShutdown and leaves later event streams unvisited", () => {
        const explodingFailure = new Error("stub event stream teardown failed");
        const explodingBroker = RequestAbortBroker.standalone();
        const laterBroker = RequestAbortBroker.standalone();
        const laterEventStream = StubStreamEngine.eventStream({ releasesBrokerOnEnd: laterBroker });

        registry.track(explodingBroker);
        registry.markStreaming(
            explodingBroker,
            asStreamingEngine(StubStreamEngine.eventStream({ throwsOnEnd: explodingFailure }))
        );
        registry.track(laterBroker);
        registry.markStreaming(laterBroker, asStreamingEngine(laterEventStream));

        let caughtError: unknown = null;

        try
        {
            registry.endEventStreamsForShutdown();
        }
        catch (sweepError)
        {
            caughtError = sweepError;
        }

        expect(caughtError).toBe(explodingFailure);
        expect(laterEventStream.endCallCount).toBe(0);
    });

    test("interleaved tracking, marking and releasing keeps size exact at every step", () => {
        const firstBroker = RequestAbortBroker.standalone();
        const secondBroker = RequestAbortBroker.standalone();
        const thirdBroker = RequestAbortBroker.standalone();

        expect(registry.size).toBe(0);

        registry.track(firstBroker);
        expect(registry.size).toBe(1);

        registry.track(secondBroker);
        registry.markStreaming(secondBroker, asStreamingEngine(StubStreamEngine.eventStream()));
        expect(registry.size).toBe(2);

        firstBroker.release();
        expect(registry.size).toBe(1);

        registry.track(thirdBroker);
        expect(registry.size).toBe(2);

        secondBroker.release();
        thirdBroker.release();
        expect(registry.size).toBe(0);
    });
});
