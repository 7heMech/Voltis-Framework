import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { StoreDisposalRecorder } from "@voltis/modules/Testing/Internal/Container/StoreDisposalRecorder";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The recorder the kernel suites pin request outcomes with: it counts
 * the stores a container makes and every disposal call with its
 * outcome, while each store stays the container's own and still runs
 * its real disposal.
 */

const COMPLETED: ScopeOutcome = { outcome: "completed" };
const THREW: ScopeOutcome = { outcome: "failed", reason: "threw" };

describe("StoreDisposalRecorder", () => {
    test("records nothing until the container makes a store", () => {
        const recorder = new StoreDisposalRecorder(createTestServiceContainer());

        expect(recorder.storesCreated).toBe(0);
        expect(recorder.disposeCallCount).toBe(0);
        expect(recorder.disposedOutcomes).toEqual([]);
    });

    test("each store is a real one from the container's factory, and its disposal still runs", () => {
        const container = createTestServiceContainer();
        const recorder = new StoreDisposalRecorder(container);

        const store = container.createRequestScopedInstanceStore();
        const receivedOutcomes: ScopeOutcome[] = [];
        store.onDispose((outcome) => receivedOutcomes.push(outcome));
        store.dispose(THREW);

        expect(store).toBeInstanceOf(RequestScopedInstanceStore);
        expect(store.isDisposed).toBe(true);
        expect(receivedOutcomes).toEqual([THREW]);
        expect(recorder.storesCreated).toBe(1);
    });

    test("records every disposal call with its outcome, in order, across stores", () => {
        const container = createTestServiceContainer();
        const recorder = new StoreDisposalRecorder(container);

        container.createRequestScopedInstanceStore().dispose(COMPLETED);
        container.createRequestScopedInstanceStore().dispose(THREW);

        expect(recorder.storesCreated).toBe(2);
        expect(recorder.disposedOutcomes).toEqual([COMPLETED, THREW]);
    });

    test("a second disposal of one store is counted, though the store itself ignores it", () => {
        const container = createTestServiceContainer();
        const recorder = new StoreDisposalRecorder(container);

        const store = container.createRequestScopedInstanceStore();
        store.dispose(COMPLETED);
        store.dispose(THREW);

        expect(recorder.disposeCallCount).toBe(2);
        expect(recorder.disposedOutcomes).toEqual([COMPLETED, THREW]);
    });

    test("a store made before the recorder was attached is not recorded", () => {
        const container = createTestServiceContainer();
        const earlierStore = container.createRequestScopedInstanceStore();
        const recorder = new StoreDisposalRecorder(container);

        earlierStore.dispose(COMPLETED);

        expect(recorder.storesCreated).toBe(0);
        expect(recorder.disposeCallCount).toBe(0);
    });
});
