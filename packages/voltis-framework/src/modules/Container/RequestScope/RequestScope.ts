import { AsyncLocalStorage } from "node:async_hooks";

import { NoActiveRequestScopeError } from "@voltis/modules/Container/RequestScope/Errors/NoActiveRequestScopeError";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance — a kernel entering a frame through one
 * copy must be observed by a facade reading through another. The full
 * cross-bundle rationale is documented once, on `GlobalServiceSlot`.
 */
const REQUEST_SCOPE_STORAGE_KEY = Symbol.for("voltis.framework.RequestScope.storage");

type RequestScopeStorageBox = {
    readonly storage: AsyncLocalStorage<RequestScopeFrame>;

    /** The frame each `runOutside()` was called from, for the frameless work it runs. */
    readonly leftFrameStorage: AsyncLocalStorage<RequestScopeFrame>;
};

/**
 * The ambient carrier for per-invocation state: each kernel opens a
 * {@link RequestScopeFrame} around one unit of work (`HttpKernel` per
 * HTTP request, `ConsoleKernel` per command invocation, `JobKernel` per
 * job attempt), and anything running inside it — middleware, handlers,
 * exception layers, facades,
 * helpers — can read the frame without the store being threaded by
 * parameter. This is what lets a static facade resolve request-scoped
 * services without leaking state across concurrent requests.
 *
 * Propagation is `AsyncLocalStorage`: the frame follows the async graph
 * of the callback across awaits, microtasks, and timers. Frames nest —
 * a scope opened inside another (e.g. a console command dispatched from
 * an HTTP handler via `Application.callCommand`) shadows the outer
 * frame for its own async graph, and the outer frame is restored when
 * the inner callback settles. A frame names the one it was opened in
 * as its `parentFrame` when both belong to one request, as that
 * command's does; {@link liveFrameChain} walks those links, for the
 * state a whole request shares. {@link runOutside} runs work with no
 * frame at all, for a command that declares itself outside the scope.
 *
 * Reads outside any frame fail loud through {@link requireFrame};
 * `currentFrame()` is the soft read for consumers that own the
 * "no scope" decision themselves — e.g. a singleton service that
 * behaves per-request only when a scope is active (the hybrid facade
 * pattern).
 *
 * Deliberately absent from `FrameworkGlobalsReset`: the storage box
 * holds no binding state — outside `run()` it reads empty, and frames
 * die with the async graphs that created them — so there is nothing a
 * boot-isolation sweep could leak, and deleting the key mid-run would
 * sever live frames from their readers.
 */
export abstract class RequestScope
{
    public static readonly displayName: string = "RequestScope";

    /**
     * Open a frame around one unit of work. The frame is visible to
     * everything in the callback's async graph and to nothing outside
     * it; the callback's return value (promise included) passes through
     * unchanged, and thrown errors propagate unaltered.
     *
     * The low-level primitive the kernels and tests open frames with:
     * the caller builds the frame and disposes its store, and disposal
     * is what runs the request-end work hooked to it — the unit of
     * work's report, the leak net's sweep. Out-of-band work uses
     * `container.runInScope()`, which builds the frame and disposes the
     * store with the work's outcome.
     */
    public static run<ReturnType>(frame: RequestScopeFrame, callback: () => ReturnType): ReturnType
    {
        return RequestScope.readStorage().run(frame, callback);
    }

    /**
     * Runs `callback` outside any request scope, though the code that
     * calls it runs in one: the inherited frame is invisible to
     * everything in the callback's async graph, which reads as frameless.
     * A command that declares itself outside the scope runs this way
     * when an HTTP handler or another command calls it in-process, so it
     * never reaches its caller's frame: staging inside it is refused as
     * it is outside any scope, and never lands in the caller's unit of
     * work. The frame it was called from is remembered, for
     * {@link frameLeftByRunOutside}: the work is still that request's
     * own, so the objects that request's ORM handed out stay usable in
     * it, and no other request's are.
     */
    public static runOutside<ReturnType>(callback: () => ReturnType): ReturnType
    {
        const box = RequestScope.readBox();
        const leftFrame = box.storage.getStore() ?? box.leftFrameStorage.getStore() ?? null;

        return box.storage.exit(() =>
            leftFrame === null ? box.leftFrameStorage.exit(callback) : box.leftFrameStorage.run(leftFrame, callback)
        );
    }

    /**
     * The frame `runOutside()` was called from, for work that runs
     * outside any frame because a request stepped out of its own; `null`
     * inside a frame, and for work no request started — boot, or a timer
     * set at boot. This is what tells a request's own frameless work
     * from any other code: an object the ORM handed out is usable in the
     * first and refused in the second.
     */
    public static frameLeftByRunOutside(): RequestScopeFrame | null
    {
        const box = RequestScope.readBox();

        return box.storage.getStore() === undefined ? box.leftFrameStorage.getStore() ?? null : null;
    }

    /**
     * The live frames this async work runs within, innermost first: the
     * current frame, then each `parentFrame` above it, stopping before
     * the first whose scope has ended. Empty outside a live scope. For a
     * command called in-process from an HTTP handler it is the command's
     * frame and then the handler's, while the handler's scope lasts.
     */
    public static liveFrameChain(): readonly RequestScopeFrame[]
    {
        const chain: RequestScopeFrame[] = [];
        let frame = RequestScope.currentFrame();

        while (frame !== null && frame.requestScopedInstanceStore.isDisposed === false)
        {
            chain.push(frame);
            frame = frame.parentFrame;
        }

        return chain;
    }

    /**
     * The outermost frame of {@link liveFrameChain} — the request the
     * current frame belongs to, as far as it still runs — or `null`
     * outside a live scope.
     */
    public static outermostLiveFrame(): RequestScopeFrame | null
    {
        return RequestScope.liveFrameChain().at(-1) ?? null;
    }

    /**
     * The frame this async work inherited, or `null` outside any scope.
     * A RAW read: it returns the frame even after its scope has ended
     * (the kernel disposed the store when the handler returned), so
     * work that outlives its invocation still sees where it came from.
     * Pair with {@link hasActiveFrame} — or the store's own
     * `isDisposed` — when liveness matters; callers that must have a
     * frame use {@link requireFrame} instead.
     */
    public static currentFrame(): RequestScopeFrame | null
    {
        return RequestScope.readStorage().getStore() ?? null;
    }

    /**
     * Whether this async work is inside a LIVE request scope: a frame
     * is present and its store has not been disposed. This is the read
     * hybrid consumers branch on — a frame inherited past its request's
     * settlement (a fire-and-forget continuation outliving the
     * response) reports `false` here even though {@link currentFrame}
     * still returns it.
     */
    public static hasActiveFrame(): boolean
    {
        const activeFrame = RequestScope.readStorage().getStore();

        return activeFrame !== undefined && activeFrame.requestScopedInstanceStore.isDisposed === false;
    }

    /**
     * The inherited frame, failing loud when none is present. Like
     * {@link currentFrame} this is a presence read, not a liveness
     * read — an ended scope still returns its frame, so consumers that
     * distinguish "ended" from "missing" (the request-scoped slot does,
     * with its own tailored error) can layer that check themselves.
     * Callers pass their consumer-facing surface as `accessDescription`
     * (a facade passes its service label) so the error names what was
     * actually invoked rather than this internal accessor.
     */
    public static requireFrame(options?: { readonly accessDescription?: string }): RequestScopeFrame
    {
        const activeFrame = RequestScope.readStorage().getStore();

        if (activeFrame === undefined)
        {
            throw new NoActiveRequestScopeError({
                accessDescription: options?.accessDescription ?? "RequestScope.requireFrame()",
            });
        }

        return activeFrame;
    }

    private static readStorage(): AsyncLocalStorage<RequestScopeFrame>
    {
        return RequestScope.readBox().storage;
    }

    private static readBox(): RequestScopeStorageBox
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[REQUEST_SCOPE_STORAGE_KEY] as RequestScopeStorageBox | undefined;

        if (existingBox !== undefined)
        {
            return existingBox;
        }

        const freshBox: RequestScopeStorageBox = {
            storage: new AsyncLocalStorage<RequestScopeFrame>(),
            leftFrameStorage: new AsyncLocalStorage<RequestScopeFrame>(),
        };

        globalRecord[REQUEST_SCOPE_STORAGE_KEY] = freshBox;

        return freshBox;
    }
}
