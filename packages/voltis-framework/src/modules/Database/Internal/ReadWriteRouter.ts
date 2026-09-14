import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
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
 *      unless this invocation has already routed a write-natured
 *      operation to this connection's write side (tagged templates
 *      count: unparsed, every one is recorded as a potential write),
 *      in which case sticky keeps reads on the write side so
 *      replication lag cannot lose the caller's own writes.
 *
 * Sticky is AMBIENT, via the hybrid singleton pattern: this router is
 * process-wide (pools honestly are), and per-invocation state lives
 * only in the request scope's instance store — `DatabaseRequestState`
 * is resolved through the active frame's store per call, so
 * concurrent requests can never see each other's flags and the
 * router's own fields carry zero per-request state. No live frame, no
 * read side, or `sticky: false` → the whole mechanism is a no-op.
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

        const resolved = await this.resolveRequestState();

        if (resolved !== null && resolved.state.hasStickyWrite(this.connectionName))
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

        const resolved = await this.resolveRequestState();

        if (resolved !== null)
        {
            resolved.state.flagStickyWrite(this.connectionName);
        }
    }

    /**
     * The per-invocation state, or null outside a LIVE request scope.
     * Resolution goes through the frame's own instance store — the
     * request-scoped registration memoises there, so every resolution
     * within one invocation returns the same instance and nothing
     * lands on this singleton.
     *
     * Public because sticky is not its only reader: a stream's pooled
     * lease registers with the same per-invocation state so an
     * abandoned stream is closed when the request settles, and both
     * must reach it by exactly this route. The store comes back beside
     * the state because a registration needs it, as
     * `registerOpenManualTransaction(handle, store)` does.
     */
    public async resolveRequestState(): Promise<ResolvedRequestState | null>
    {
        // No LIVE scope: either this call is outside any request or
        // command invocation, or it is a continuation that outlived its
        // request's settlement. Either way there is no per-invocation
        // store to hold sticky, so the caller treats sticky as off.
        if (RequestScope.hasActiveFrame() === false)
        {
            return null;
        }

        const activeFrame = RequestScope.currentFrame();

        // `hasActiveFrame()` already proved a frame is present, so this
        // narrows `currentFrame()`'s nullable return rather than
        // describing a second way to be scopeless.
        if (activeFrame === null)
        {
            return null;
        }

        const store = activeFrame.requestScopedInstanceStore;

        return { state: await this.container.resolve(DatabaseRequestState, store), store };
    }
}
