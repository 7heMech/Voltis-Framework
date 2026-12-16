import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ScopeOutcome } from "#voltis/modules/Container/Types/ScopeOutcome";

export type TestRequestScopeOptions = {
    /**
     * The channel the frame is opened as; `TEST` by default. A suite that
     * tests what code does in a request, a command or a job attempt opens
     * that channel's frame, with a `channelContext` standing in for its
     * context (a `JobContext` from `TestJobContexts`, say).
     */
    readonly channel?: RequestScopeChannel;

    /** Stands in for the channel context; defaults to an empty object. */
    readonly channelContext?: object;

    /**
     * The per-invocation store to carry. Pass one explicitly when the
     * test asserts against it (memoisation, disposal); defaults to a
     * fresh store per call.
     */
    readonly store?: RequestScopedInstanceStore;

    /**
     * The frame this one is opened in, as part of one request, as an
     * in-process command's frame names its caller's; defaults to `null`,
     * a frame that starts a request of its own.
     */
    readonly parentFrame?: RequestScopeFrame | null;
};

/**
 * Open a frame around a callback, `RequestScopeChannel.TEST` unless
 * `options.channel` names another — the framework-internal shorthand for
 * suites exercising request-scoped behaviour without a kernel. Constructing the store directly (rather
 * than via `container.createRequestScopedInstanceStore()`) is
 * deliberate here: the helper exists so tests need no container to
 * hand.
 */
export function runInTestRequestScope<ReturnType>(
    callback: () => ReturnType,
    options: TestRequestScopeOptions = {}
): ReturnType
{
    return RequestScope.run(testRequestFrame(options), callback);
}

/**
 * The frame `runInTestRequestScope()` would open, for a suite that needs
 * the frame itself: to name it as another frame's parent, to compare it,
 * or to open it with `RequestScope.run()` around work of its own.
 */
export function testRequestFrame(options: TestRequestScopeOptions = {}): RequestScopeFrame
{
    return {
        requestScopedInstanceStore: options.store ?? new RequestScopedInstanceStore(),
        channel: options.channel ?? RequestScopeChannel.TEST,
        channelContext: options.channelContext ?? {},
        parentFrame: options.parentFrame ?? null,
    };
}

/**
 * A test body that runs as code of one request runs: each call opens a
 * fresh `RequestScopeChannel.TEST` frame around `body`, so the objects
 * the ORM hands out inside it are usable there, since such an object is
 * usable only in its own request. For a test that builds units of work
 * by hand over the frame's store, read through
 * `RequestScope.requireFrame()`.
 */
export function inTestRequestScope<ArgumentTypes extends unknown[], ResultType>(
    body: (...args: ArgumentTypes) => ResultType
): (...args: ArgumentTypes) => ResultType
{
    return (...args) => runInTestRequestScope(() => body(...args));
}

/**
 * Runs `work` in a `RequestScopeChannel.TEST` frame over a store of its
 * own, then ends the scope as a kernel ends a request: the store is
 * disposed with the `outcome` the test states, so its disposal
 * listeners — the unit of work's request-end report, the database's
 * leak nets — run as they do when a request ends that way. The store is
 * disposed with that outcome whether `work` returns or throws, and a
 * throw then propagates. The store is handed to `work` for a test that
 * resolves through it.
 */
export async function runInEndingTestRequestScope<ResultType>(
    work: (store: RequestScopedInstanceStore) => Promise<ResultType> | ResultType,
    outcome: ScopeOutcome = { outcome: "completed" },
    options: Omit<TestRequestScopeOptions, "store"> = {}
): Promise<ResultType>
{
    const store = new RequestScopedInstanceStore();

    try
    {
        return await runInTestRequestScope(async () => await work(store), { ...options, store });
    }
    finally
    {
        store.dispose(outcome);
    }
}
