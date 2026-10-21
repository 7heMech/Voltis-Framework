import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";

export type TestRequestScopeOptions = {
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
 * Open a `RequestScopeChannel.TEST` frame around a callback — the
 * framework-internal shorthand for suites exercising request-scoped
 * behaviour without a kernel. Constructing the store directly (rather
 * than via `container.createRequestScopedInstanceStore()`) is
 * deliberate here: the helper exists so tests need no container to
 * hand.
 */
export function runInTestRequestScope<ReturnType>(
    callback: () => ReturnType,
    options: TestRequestScopeOptions = {}
): ReturnType
{
    return RequestScope.run(
        {
            requestScopedInstanceStore: options.store ?? new RequestScopedInstanceStore(),
            channel: RequestScopeChannel.TEST,
            channelContext: options.channelContext ?? {},
            parentFrame: options.parentFrame ?? null,
        },
        callback
    );
}
