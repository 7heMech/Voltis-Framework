import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";

/**
 * Records the request-scoped stores a container hands out and every
 * call that disposes one, with the outcome it was given, so a suite can
 * pin how a kernel ends each request or command it runs.
 *
 * The stores are the container's own, made by its own factory, and each
 * disposal still runs the store's real `dispose()`: only the calls are
 * observed. Counting the calls, rather than reading `isDisposed`, is
 * what tells one disposal from two, since a second `dispose()` changes
 * nothing a store shows.
 */
export class StoreDisposalRecorder
{
    private storesCreatedCount: number = 0;
    private readonly outcomesDisposedWith: ScopeOutcome[] = [];

    /** Wraps `container`'s store factory: every store it makes from now on is recorded. */
    public constructor(container: ServiceContainer)
    {
        const createStore = container.createRequestScopedInstanceStore.bind(container);

        container.createRequestScopedInstanceStore = (): RequestScopedInstanceStore =>
        {
            const store = createStore();
            const disposeStore = store.dispose.bind(store);

            this.storesCreatedCount += 1;

            store.dispose = (outcome: ScopeOutcome): void =>
            {
                this.outcomesDisposedWith.push(outcome);
                disposeStore(outcome);
            };

            return store;
        };
    }

    /** How many stores the container has made since the recorder was attached. */
    public get storesCreated(): number
    {
        return this.storesCreatedCount;
    }

    /** How many times any of those stores has been disposed, a repeat call included. */
    public get disposeCallCount(): number
    {
        return this.outcomesDisposedWith.length;
    }

    /** The outcome each disposal was given, in the order the calls were made. */
    public get disposedOutcomes(): readonly ScopeOutcome[]
    {
        return this.outcomesDisposedWith;
    }
}
