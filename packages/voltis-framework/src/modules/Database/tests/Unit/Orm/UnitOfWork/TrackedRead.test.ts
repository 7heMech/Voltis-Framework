import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { UnitOfWorkUnavailableError } from "#voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { UnitOfWorkEngine } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { UnitOfWorkSettings } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { TestEventDispatcher } from "#voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * A tracked read, begun by the engine before the read sends any SQL:
 * the calling code's scope is resolved once, a scope that has already
 * ended is refused there, and every later ask for the state refuses
 * once the scope ends, so nothing is tracked into an ended scope.
 */

/** An engine over the default settings; beginning a read needs nothing else. */
function createEngine(): UnitOfWorkEngine
{
    const container = createTestServiceContainer();

    return new UnitOfWorkEngine(UnitOfWorkSettings.fromConfig(undefined, undefined, false), container, TestEventDispatcher.releaserFor(container));
}

describe("UnitOfWorkEngine.beginRead() and the TrackedRead it hands back", () => {
    test("begun in a live scope, it hands back that scope's state on every ask", () => {
        const engine = createEngine();
        const store = new RequestScopedInstanceStore();

        const { read, scopeState } = runInTestRequestScope(() => ({
            read: engine.beginRead("find()"),
            scopeState: store.get(UnitOfWorkState.STORE_KEY),
        }), { store: store });

        expect(scopeState).toBeInstanceOf(UnitOfWorkState);
        expect(read.liveState()).toBe(scopeState as UnitOfWorkState);
        expect(read.liveState()).toBe(scopeState as UnitOfWorkState);
    });

    test("begun outside any scope, it tracks nothing: its state is null", () => {
        expect(createEngine().beginRead("all()").liveState()).toBeNull();
    });

    test("begun after its scope has ended, it is refused at once, naming the read", () => {
        const engine = createEngine();
        const store = new RequestScopedInstanceStore();

        store.dispose({ outcome: "completed" });

        const refusal = runInTestRequestScope(
            () => FailureCapture.thrown(() => engine.beginRead("get()"), UnitOfWorkUnavailableError),
            { store: store }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "get()"]);
    });

    test("asked inside another live scope, it hands back the state of the scope it began in, and refuses once that scope ends, though the other is live", () => {
        const engine = createEngine();
        const beganInStore = new RequestScopedInstanceStore();
        const otherStore = new RequestScopedInstanceStore();
        const read = runInTestRequestScope(() => engine.beginRead("first()"), { store: beganInStore });
        const beganInState = beganInStore.get(UnitOfWorkState.STORE_KEY);

        const askedInOtherScope = runInTestRequestScope(() =>
        {
            const otherState = engine.beginRead("first()").liveState();

            return { stateHandedBack: read.liveState(), otherState: otherState };
        }, { store: otherStore });

        expect(askedInOtherScope.stateHandedBack).toBe(beganInState as UnitOfWorkState);
        expect(askedInOtherScope.otherState).not.toBe(askedInOtherScope.stateHandedBack);

        beganInStore.dispose({ outcome: "completed" });

        const refusal = runInTestRequestScope(() => FailureCapture.thrown(() => read.liveState(), UnitOfWorkUnavailableError), { store: otherStore });

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "first()"]);
    });

    test("once its scope ends after it began, the next ask for the state is refused, naming the read, wherever the ask runs", () => {
        const engine = createEngine();
        const store = new RequestScopedInstanceStore();
        const read = runInTestRequestScope(() => engine.beginRead("paginate()"), { store: store });

        store.dispose({ outcome: "completed" });

        // Asked outside the scope's frame: the read remembers the scope it began in.
        const refusal = FailureCapture.thrown(() => read.liveState(), UnitOfWorkUnavailableError);

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "paginate()"]);
    });
});
