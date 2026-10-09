import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";

export class RequestScopedInstanceStore
{
    private readonly instancesByKey: Map<string, unknown>;
    private readonly disposalListeners: ((outcome: ScopeOutcome) => void)[];
    private disposed: boolean;

    public constructor()
    {
        this.instancesByKey = new Map();
        this.disposalListeners = [];
        this.disposed = false;
    }

    public get(resolutionKey: string): unknown
    {
        this.assertNotDisposed();

        if (this.instancesByKey.has(resolutionKey))
        {
            return this.instancesByKey.get(resolutionKey);
        }

        return undefined;
    }

    public has(resolutionKey: string): boolean
    {
        this.assertNotDisposed();
        return this.instancesByKey.has(resolutionKey);
    }

    public set(resolutionKey: string, instance: unknown): void
    {
        this.assertNotDisposed();
        this.instancesByKey.set(resolutionKey, instance);
    }

    /**
     * Whether {@link dispose} has run. Read by the request-scope layer to
     * distinguish an ended scope (the request already settled) from a
     * missing one, so each failure surfaces with its own explanation.
     */
    public get isDisposed(): boolean
    {
        return this.disposed;
    }

    /**
     * Register a listener to run exactly once, when this store is
     * disposed — the per-request teardown seam (the Database module's
     * leaked-manual-transaction net registers here). Listeners run in
     * registration order, after the store has flipped to its disposed
     * state and cleared its instances, so a listener observes the
     * ended scope, never a half-live one. Each receives the outcome the
     * scope was disposed with.
     *
     * Listeners must not throw. Both kernels call {@link dispose}
     * from a `finally`, so a propagating listener failure would
     * corrupt the response path or a command's exit code — a throwing
     * listener is therefore isolated and handed to `reportError(...)`
     * (loud on the global error channel; this module cannot log), and
     * never reaches the disposer.
     */
    public onDispose(disposalListener: (outcome: ScopeOutcome) => void): void
    {
        this.assertNotDisposed();
        this.disposalListeners.push(disposalListener);
    }

    /**
     * End the scope, stating how it ended — required, never implied:
     * the kernels pass what their invocation's outcome recorder saw, and
     * out-of-band code that opened its own scope states its own. The
     * first disposal decides; a later call is a no-op, even one that
     * re-enters from inside a listener.
     */
    public dispose(outcome: ScopeOutcome): void
    {
        if (this.disposed)
        {
            return;
        }

        this.instancesByKey.clear();
        this.disposed = true;

        // Snapshot-and-clear before running: the store keeps no
        // listener past its disposal.
        const listenersToRun = this.disposalListeners.splice(0);

        for (const disposalListener of listenersToRun)
        {
            try
            {
                disposalListener(outcome);
            }
            catch (listenerFailure)
            {
                // `reportError` is a Bun global (this package is
                // Bun-only) — its existence is pinned by this store's
                // own test suite. TODO(VOLT-465): route this through a
                // framework-owned crash channel once one exists.
                reportError(listenerFailure);
            }
        }
    }

    private assertNotDisposed(): void
    {
        if (!this.disposed)
        {
            return;
        }

        throw new Error("Cannot use a request-scoped instance store after it has been disposed.");
    }
}
