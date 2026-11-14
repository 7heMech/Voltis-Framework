import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

/** The per-invocation state and the store it was resolved through — what a leak-net registration needs, as one value. */
export type ResolvedRequestState = {
    readonly state: DatabaseRequestState;
    readonly store: RequestScopedInstanceStore;
};

/**
 * Decides which pool side serves one operation, in strict priority
 * order:
 *
 *   1. An explicit pin (`db().read` / `db().write`) wins over
 *      everything — including sticky.
 *   2. Write-natured operations (the write verbs, `unsafeRaw`, and
 *      tagged templates — which are never parsed to guess intent) go
 *      to the write side.
 *   3. Read-natured operations go to the read side when one exists —
 *      unless this request has already routed a write-natured
 *      operation to this connection's write side (tagged templates
 *      count: unparsed, every one is recorded as a potential write),
 *      in which case sticky keeps reads on the write side so
 *      replication lag cannot lose the caller's own writes.
 *
 * Sticky is AMBIENT, via the hybrid singleton pattern: this router is
 * process-wide (pools honestly are), and per-request state lives only
 * in request scopes' instance stores — `DatabaseRequestState` is
 * resolved through a frame's store per call, so concurrent requests
 * can never see each other's flags and the router's own fields carry
 * zero per-request state. The flags are the request's, read from and
 * written to the state of its outermost live frame: a command an HTTP
 * handler calls in-process sees the handler's flags, and its own
 * writes keep the handler's later reads on the write side. No live
 * frame, no read side, or `sticky: false` → the whole mechanism is a
 * no-op.
 *
 * A request whose outermost live frame is a job's attempt counts as
 * sticky from its start, on every connection: the job was queued
 * because of a write, and a replica may not have caught up with it.
 * An explicit `read` pin still wins, and `sticky: false` still opts out.
 */
export class ReadWriteRouter
{
    public constructor(
        private readonly connectionName: string,
        private readonly hasReadSide: boolean,
        private readonly isStickyEnabled: boolean,
        private readonly container: ServiceContainer
    ) {}

    /**
     * `naturalSide` is the operation's own semantics — what the verb
     * means, before pins and sticky are considered.
     */
    public async resolveSideForOperation(
        naturalSide: ConnectionSide,
        pinnedSide: ConnectionSide | null
    ): Promise<ConnectionSide>
    {
        const chosenSide = await this.chooseSide(naturalSide, pinnedSide);

        if (naturalSide === ConnectionSide.Write && chosenSide === ConnectionSide.Write)
        {
            await this.flagStickyWrite();
        }

        return chosenSide;
    }

    private async chooseSide(naturalSide: ConnectionSide, pinnedSide: ConnectionSide | null): Promise<ConnectionSide>
    {
        if (pinnedSide !== null)
        {
            return pinnedSide;
        }

        if (naturalSide === ConnectionSide.Write || this.hasReadSide === false)
        {
            return ConnectionSide.Write;
        }

        if (this.isStickyEnabled && RequestScope.outermostLiveFrame()?.channel === RequestScopeChannel.JOB)
        {
            return ConnectionSide.Write;
        }

        const stickyState = await this.resolveStickyState();

        if (stickyState !== null && stickyState.hasStickyWrite(this.connectionName))
        {
            return ConnectionSide.Write;
        }

        return ConnectionSide.Read;
    }

    private async flagStickyWrite(): Promise<void>
    {
        // Without a read side there is nothing to misroute, and with
        // sticky disabled the caller opted out — either way, no state.
        if (this.hasReadSide === false || this.isStickyEnabled === false)
        {
            return;
        }

        const stickyState = await this.resolveStickyState();

        if (stickyState !== null)
        {
            stickyState.flagStickyWrite(this.connectionName);
        }
    }

    /**
     * This invocation's own state, or null outside a LIVE request scope:
     * the state of the current frame, through the frame's own instance
     * store — the request-scoped registration memoises there, so every
     * resolution within one invocation returns the same instance and
     * nothing lands on this singleton.
     *
     * Public because a stream's pooled lease registers with it, so an
     * abandoned stream is closed when the invocation that opened it
     * settles — a command called in-process included, at its own end.
     * The store comes back beside the state because a registration needs
     * it, as `registerOpenManualTransaction(handle, store)` does.
     */
    public async resolveRequestState(): Promise<ResolvedRequestState | null>
    {
        // No LIVE scope: either this call is outside any request or
        // command invocation, or it is a continuation that outlived its
        // request's settlement. Either way there is no per-invocation
        // store to register with, so the caller arms nothing.
        const [currentLiveFrame] = RequestScope.liveFrameChain();

        if (currentLiveFrame === undefined)
        {
            return null;
        }

        const store = currentLiveFrame.requestScopedInstanceStore;

        return { state: await this.container.resolve(DatabaseRequestState, store), store };
    }

    /**
     * The state that holds the request's sticky flags: the state of the
     * outermost live frame, so a command called in-process shares its
     * caller's. Null outside a live scope, where sticky is off.
     */
    private async resolveStickyState(): Promise<DatabaseRequestState | null>
    {
        const outermostLiveFrame = RequestScope.outermostLiveFrame();

        if (outermostLiveFrame === null)
        {
            return null;
        }

        return await this.container.resolve(DatabaseRequestState, outermostLiveFrame.requestScopedInstanceStore);
    }
}
