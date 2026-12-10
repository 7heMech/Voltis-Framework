import { describe, expect, test } from "bun:test";
import { IsolatedFailure } from "@voltis/modules/Container/Errors/IsolatedFailure";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";

const COMPLETED_OUTCOME: ScopeOutcome = { outcome: "completed" };
const THREW_OUTCOME: ScopeOutcome = { outcome: "failed", reason: "threw" };

/**
 * Stores an instance only `store` holds, built in a frame that is gone
 * once this returns, and hands back a weak reference to it.
 */
function storeAnInstanceOnlyTheStoreHolds(store: RequestScopedInstanceStore): WeakRef<object>
{
    const instance = { marker: "scoped", payload: new Array(1_000).fill("request data") };

    store.set("Temporary", instance);

    return new WeakRef(instance);
}

describe("RequestScopedInstanceStore", () => {
    describe("basic usage before dispose", () => {
        test("set then get returns the same reference", () => {
            const store = new RequestScopedInstanceStore();
            const instance = { marker: "scoped" };

            store.set("PerRequestService", instance);

            expect(store.get("PerRequestService")).toBe(instance);
        });

        test("has is false before set and true after set", () => {
            const store = new RequestScopedInstanceStore();

            expect(store.has("PerRequestService")).toBe(false);
            store.set("PerRequestService", { marker: "scoped" });
            expect(store.has("PerRequestService")).toBe(true);
        });

        test("get returns undefined for an unknown resolution key", () => {
            const store = new RequestScopedInstanceStore();

            expect(store.get("Missing")).toBeUndefined();
        });
    });

    describe("dispose semantics", () => {
        test("dispose lets go of every instance, so a store something keeps past its request keeps nothing of it", async () => {
            // A disposed store can outlive its request, held by a frame a
            // stream or a timer captured; disposal clearing the store is
            // what keeps the request's instances from living as long. Each
            // store is held to the end of the case, so its instance can go
            // only if disposal let go of it. The work repeats, and the last
            // run is not asked about, since the runtime may still hold
            // what the most recent work touched.
            const disposedStores: RequestScopedInstanceStore[] = [];

            const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld(() =>
            {
                const store = new RequestScopedInstanceStore();
                const instance = storeAnInstanceOnlyTheStoreHolds(store);

                store.dispose(COMPLETED_OUTCOME);
                disposedStores.push(store);

                return instance;
            });

            expect(stillHeld).toEqual([]);

            for (const store of disposedStores)
            {
                expect(() => store.has("Temporary")).toThrow(
                    "Cannot use a request-scoped instance store after it has been disposed."
                );
            }
        }, 15_000);

        test("get on a disposed store throws with a clear message", () => {
            const store = new RequestScopedInstanceStore();
            store.dispose(COMPLETED_OUTCOME);

            expect(() => store.get("Anything")).toThrow(
                "Cannot use a request-scoped instance store after it has been disposed."
            );
        });

        test("set on a disposed store throws with a clear message", () => {
            const store = new RequestScopedInstanceStore();
            store.dispose(COMPLETED_OUTCOME);

            expect(() => store.set("NewService", {})).toThrow(
                "Cannot use a request-scoped instance store after it has been disposed."
            );
        });

        test("double dispose is safe and does not throw on the second call", () => {
            const store = new RequestScopedInstanceStore();

            expect(() => {
                store.dispose(COMPLETED_OUTCOME);
                store.dispose(COMPLETED_OUTCOME);
            }).not.toThrow();
        });
    });

    describe("onDispose — the per-request teardown seam", () => {
        test("a registered listener runs exactly once, when dispose runs, and receives the outcome the scope ended with", () => {
            // Per-scope teardown tells finished work from abandoned work
            // by this argument alone, so it must arrive exactly as the
            // disposer stated it.
            const store = new RequestScopedInstanceStore();
            const receivedOutcomes: ScopeOutcome[] = [];

            store.onDispose((outcome) => {
                receivedOutcomes.push(outcome);
            });

            expect(receivedOutcomes).toEqual([]);
            store.dispose(THREW_OUTCOME);
            expect(receivedOutcomes).toEqual([THREW_OUTCOME]);
        });

        test("listeners observe the ENDED scope — disposed is already true and the store already refuses reads", () => {
            // Teardown must see the honest end state: cleanup that could
            // still resolve services through the store would race the
            // very disposal it runs inside.
            const store = new RequestScopedInstanceStore();
            let observedDisposedFlag: boolean | null = null;
            let observedStoreRefusal = false;

            store.set("Temporary", { marker: "scoped" });
            store.onDispose(() => {
                observedDisposedFlag = store.isDisposed;

                try
                {
                    store.has("Temporary");
                }
                catch
                {
                    observedStoreRefusal = true;
                }
            });

            store.dispose(COMPLETED_OUTCOME);

            expect<boolean | null>(observedDisposedFlag).toBe(true);
            expect(observedStoreRefusal).toBe(true);
        });

        test("multiple listeners run in registration order", () => {
            const store = new RequestScopedInstanceStore();
            const observedOrder: string[] = [];

            store.onDispose(() => observedOrder.push("first"));
            store.onDispose(() => observedOrder.push("second"));
            store.onDispose(() => observedOrder.push("third"));

            store.dispose(COMPLETED_OUTCOME);

            expect(observedOrder).toEqual(["first", "second", "third"]);
        });

        test("the first disposal decides — a second dispose re-fires nothing and cannot change the outcome listeners saw", () => {
            const store = new RequestScopedInstanceStore();
            const receivedOutcomes: ScopeOutcome[] = [];

            store.onDispose((outcome) => {
                receivedOutcomes.push(outcome);
            });

            store.dispose(COMPLETED_OUTCOME);
            store.dispose(THREW_OUTCOME);

            expect(receivedOutcomes).toEqual([COMPLETED_OUTCOME]);
        });

        test("a dispose that re-enters from inside a listener changes nothing: every listener still sees the first outcome, once", () => {
            const store = new RequestScopedInstanceStore();
            const receivedOutcomes: ScopeOutcome[] = [];

            store.onDispose((outcome) => {
                receivedOutcomes.push(outcome);
                store.dispose(THREW_OUTCOME);
            });
            store.onDispose((outcome) => {
                receivedOutcomes.push(outcome);
            });

            store.dispose(COMPLETED_OUTCOME);

            expect(receivedOutcomes).toEqual([COMPLETED_OUTCOME, COMPLETED_OUTCOME]);
        });

        test("registering on an already-disposed store fails with the store's own refusal", () => {
            const store = new RequestScopedInstanceStore();
            store.dispose(COMPLETED_OUTCOME);

            expect(() => store.onDispose(() => undefined)).toThrow(
                "Cannot use a request-scoped instance store after it has been disposed."
            );
        });

        test("a throwing listener is isolated — later listeners still run, dispose() returns, and the failure is handed to reportError inside an IsolatedFailure", () => {
            // Both kernels call dispose() from a finally, so a listener
            // failure that propagated would corrupt the response path or
            // a command's exit code; the contract is that it reaches
            // reportError instead — loud, but never through the
            // disposer. It is wrapped in an IsolatedFailure, which is
            // what lets a served process log it and continue, where an
            // unmarked uncaught exception ends the process. The global
            // sink is doubled here because bun's test runner attributes
            // a real reportError call to the running test and fails it
            // — the spy pins the hand-off, which IS the store's half of
            // the contract.
            const store = new RequestScopedInstanceStore();
            const observedOrder: string[] = [];
            const reportedFailures: unknown[] = [];
            const realReportError = globalThis.reportError;

            globalThis.reportError = (failure: unknown): void => {
                reportedFailures.push(failure);
            };

            const listenerFailure = new Error("listener deliberately fails");

            try
            {
                store.onDispose(() => {
                    throw listenerFailure;
                });
                store.onDispose(() => observedOrder.push("after-the-thrower"));

                expect(() => store.dispose(COMPLETED_OUTCOME)).not.toThrow();
                expect(observedOrder).toEqual(["after-the-thrower"]);
                expect(reportedFailures).toHaveLength(1);
                expect(reportedFailures[0]).toBeInstanceOf(IsolatedFailure);
                expect(IsolatedFailure.isIsolatedFailure(reportedFailures[0])).toBe(true);
                expect((reportedFailures[0] as IsolatedFailure).cause).toBe(listenerFailure);
            }
            finally
            {
                globalThis.reportError = realReportError;
            }
        });

        test("the reportError global the disposal catch relies on actually exists on this runtime", () => {
            // The catch above depends on a free global with no import —
            // Bun provides it, but nothing else in the suite ever calls
            // the REAL one (the spy above replaces it). Were the global
            // ever absent, dispose() would raise a ReferenceError from
            // inside both kernels' finally paths — exactly the
            // response-path corruption the catch exists to prevent —
            // and every other test would stay green.
            expect(typeof globalThis.reportError).toBe("function");
        });
    });

    describe("isDisposed", () => {
        test("reports false on a fresh store and true after dispose", () => {
            const store = new RequestScopedInstanceStore();

            expect(store.isDisposed).toBe(false);
            store.dispose(COMPLETED_OUTCOME);
            expect(store.isDisposed).toBe(true);
        });

        test("reads safely on a disposed store — the one accessor that must not throw", () => {
            // The request-scope layer reads this getter to distinguish an
            // ended scope from a missing one; if it threw like get/has/set,
            // that distinction (and its tailored error) would be unreachable.
            const store = new RequestScopedInstanceStore();
            store.dispose(COMPLETED_OUTCOME);
            store.dispose(COMPLETED_OUTCOME);

            expect(store.isDisposed).toBe(true);
        });
    });
});
