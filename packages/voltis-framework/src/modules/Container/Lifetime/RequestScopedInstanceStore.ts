import { IsolatedFailure } from "@voltis/modules/Container/Errors/IsolatedFailure";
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
     * Listeners must not throw. The kernels call {@link dispose} from a
     * `finally`, so a propagating listener failure would corrupt the
     * response path or a command's exit code. A throwing listener is
     * therefore isolated: its failure never reaches the disposer, the
     * listeners after it still run, and the failure is handed to
     * `reportError(...)` inside an {@link IsolatedFailure}, since this
     * module cannot log. A served process or a queue worker logs it as an
     * error and continues. Anywhere else the runtime's own handling of an
     * uncaught exception applies.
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
                // own test suite.
                reportError(new IsolatedFailure(
                    "A listener threw while a request scope was being disposed.",
                    { cause: listenerFailure }
                ));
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
