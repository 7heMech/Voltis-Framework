import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { UnitOfWorkOperation } from "@voltis/modules/Database/Types/UnitOfWorkOperation";

/**
 * Where a unit-of-work call runs: inside a live request scope, with its
 * state; after the scope it belongs to has ended; or outside any scope.
 */
type UnitOfWorkScope =
    | { readonly status: "live"; readonly state: UnitOfWorkState }
    | { readonly status: "ended" }
    | { readonly status: "frameless" };

/**
 * The unit-of-work engine: one instance for the process, behind the
 * Database module's slot. Each request scope's unit of work — its
 * identity map, staged writes and waiting callbacks — is a
 * `UnitOfWorkState` in that scope's instance store, created on first
 * use; the engine finds the calling code's scope and serves the call
 * from that state, so no request can reach another's.
 *
 * What the engine holds across requests is the persistence registry:
 * a map weakly keyed by object, from each object a request's unit of
 * work has tracked to its record — the state that owns it, its key as
 * loaded and its snapshot. Being process-wide is what lets it recognise
 * an object another request loaded, which it refuses to write; being
 * weakly keyed, a record goes with its object.
 *
 * Outside any request scope (a module's `boot()`, the `serve` process,
 * a command declaring `runsInRequestScope = false`), there is no state
 * to track reads with, staging and `afterCommit()` are refused, and
 * `commit()`, `discard()` and `clear()` do nothing, since nothing can
 * have been staged. After the scope a call belongs to has ended, every
 * call is refused.
 */
export class UnitOfWorkEngine
{
    public static readonly displayName: string = "UnitOfWorkEngine";

    private readonly registry: PersistenceRegistry = new PersistenceRegistry();
    private readonly scopeEndReporter: ScopeEndReporter;

    public constructor(settings: UnitOfWorkSettings)
    {
        this.scopeEndReporter = new ScopeEndReporter(settings, this.registry);
    }

    /**
     * The state that tracks what a read returns, or `null` outside any
     * request scope, where reads return untracked objects. Refused once
     * the calling code's scope has ended.
     */
    public stateForReading(operation: RepositoryReadOperation): UnitOfWorkState | null
    {
        const scope = this.resolveScope();

        switch (scope.status)
        {
            case "live":
                return scope.state;
            case "ended":
                throw new UnitOfWorkUnavailableError("scope-ended", operation);
            case "frameless":
                return null;
        }
    }

    /**
     * Whether the unit of work holds a record of the object: loaded, or
     * stored by a commit, in any request.
     */
    public isTracked(persistedObject: object): boolean
    {
        return this.registry.recordFor(persistedObject) !== null;
    }

    public stage(stagedObject: object, binding: PersistenceBinding): void
    {
        this.requireLiveState("stage()").stage(stagedObject, binding);
    }

    public remove(stagedObject: object, binding: PersistenceBinding): void
    {
        this.requireLiveState("remove()").remove(stagedObject, binding);
    }

    public unstage(stagedObject: object): void
    {
        this.requireLiveState("unstage()").unstage(stagedObject);
    }

    /** Queues a callback for after the next successful commit. */
    public afterCommit(callback: TransactionHook): void
    {
        this.requireLiveState("afterCommit()").queueAfterCommit(callback);
    }

    public async commit(): Promise<void>
    {
        const scope = this.resolveScope();

        if (scope.status === "frameless")
        {
            return;
        }

        if (scope.status === "ended")
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "commit()");
        }

        // TODO: plan, execute and apply the staged writes, then run the
        // after-commit callbacks — the commit pipeline lands with the
        // planner and the executor.
        throw new Error("commit() inside a request scope is not implemented yet.");
    }

    public async transactional<ResultType>(
        _work: () => Promise<ResultType>,
        _options?: TransactionalOptions<ResultType>
    ): Promise<ResultType>
    {
        if (this.resolveScope().status === "ended")
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "transactional()");
        }

        // TODO: run work inside db(connection).transaction(...) with
        // connection and afterCommit removed from the options, queue the
        // afterCommit option with the result, and let commits inside it
        // flush within it — lands with the executor.
        throw new Error("transactional() is not implemented yet.");
    }

    /** Drops the staged writes and the waiting callbacks. */
    public discard(): void
    {
        const scope = this.resolveScope();

        if (scope.status === "frameless")
        {
            return;
        }

        if (scope.status === "ended")
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "discard()");
        }

        scope.state.discard();
    }

    /** Stops tracking every object; refused while writes are staged. */
    public clear(): void
    {
        const scope = this.resolveScope();

        if (scope.status === "frameless")
        {
            return;
        }

        if (scope.status === "ended")
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "clear()");
        }

        scope.state.clear();
    }

    private requireLiveState(operation: UnitOfWorkOperation): UnitOfWorkState
    {
        const scope = this.resolveScope();

        switch (scope.status)
        {
            case "live":
                return scope.state;
            case "ended":
                throw new UnitOfWorkUnavailableError("scope-ended", operation);
            case "frameless":
                throw new UnitOfWorkUnavailableError("no-scope", operation);
        }
    }

    /**
     * The calling code's scope. A frame whose store is disposed belongs
     * to a request that has ended — work that outlived it — which is a
     * different thing from running outside any request.
     */
    private resolveScope(): UnitOfWorkScope
    {
        const frame = RequestScope.currentFrame();

        if (frame === null)
        {
            return { status: "frameless" };
        }

        const store = frame.requestScopedInstanceStore;

        if (store.isDisposed)
        {
            return { status: "ended" };
        }

        return { status: "live", state: UnitOfWorkState.forStore(store, this.registry, this.scopeEndReporter) };
    }
}
