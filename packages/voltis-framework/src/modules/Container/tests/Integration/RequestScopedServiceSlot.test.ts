import { afterEach, describe, expect, test } from "bun:test";

import { FacadeLifetimeMismatchError } from "#voltis/modules/Container/GlobalSlots/Errors/FacadeLifetimeMismatchError";
import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { InvalidFacadeSlotNameError } from "#voltis/modules/Container/GlobalSlots/Errors/InvalidFacadeSlotNameError";
import { NullServiceBindError } from "#voltis/modules/Container/GlobalSlots/Errors/NullServiceBindError";
import { RequestScopedLifetimeMismatchError } from "#voltis/modules/Container/GlobalSlots/Errors/RequestScopedLifetimeMismatchError";
import { SlotKindCollisionError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotKindCollisionError";
import { SlotSealedError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";
import { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { RequestScopedServiceSlot } from "#voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
import { NoActiveRequestScopeError } from "#voltis/modules/Container/RequestScope/Errors/NoActiveRequestScopeError";
import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * Integration coverage for the request-scoped facade primitive against a
 * real container, real frames, and real stores: recipe binding with the
 * boot-time lifetime guard, per-frame resolution identity, the three
 * fail-loud unavailability modes, the soft tryGet, the shared serve-time
 * seal, and forFacade parity with the singleton slot's derivation.
 */

class ScopedSession
{
    public readonly sessionTag: symbol = Symbol("scoped-session");
}

class UnregisteredService
{
    public readonly unusedTag: symbol = Symbol("unregistered");
}

const slotResets: Array<() => void> = [];

function makeTrackedSlot<ServiceType extends {}>(slotKey: string): RequestScopedServiceSlot<ServiceType>
{
    const slot = new RequestScopedServiceSlot<ServiceType>({
        slotKey: slotKey,
        serviceLabel: "session() / ScopedSession",
        bootHint: "was used before the test bound a recipe. Bind one with slot.bind(...) first.",
    });
    slotResets.push(() => slot.reset());

    return slot;
}

function makeTrackedFacadeSlot<ServiceType extends {}>(
    facadeName: string,
    moduleName: string
): RequestScopedServiceSlot<ServiceType>
{
    const slot = RequestScopedServiceSlot.forFacade<ServiceType>({ facadeName: facadeName, module: moduleName });
    slotResets.push(() => slot.reset());

    return slot;
}

function createContainerWithScopedSession(): ServiceContainer
{
    const container = createTestServiceContainer();
    container.requestScoped(ScopedSession, ScopedSession);

    return container;
}

async function captureRejection(pendingRead: Promise<unknown>): Promise<unknown>
{
    try
    {
        await pendingRead;
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("Expected the promise to reject, but it resolved.");
}

function waitMilliseconds(milliseconds: number): Promise<void>
{
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe("RequestScopedServiceSlot (request-scoped facade primitive)", () => {
    afterEach(function resetEveryTrackedSlot() {
        // Unseal first — a test that sealed the write surface and then
        // failed must not leave every reset below throwing.
        GlobalServiceSlot.unsealBinds();

        for (const resetTrackedSlot of slotResets)
        {
            resetTrackedSlot();
        }

        slotResets.length = 0;
    });

    describe("forFacade — key derivation parity with the singleton slot", () => {
        test("derives app.facades.<module>.<facade> with the same kebab-casing, observable at the Symbol.for key", () => {
            const slot = makeTrackedFacadeSlot<ScopedSession>("CartTotals", "Billing");

            // Force the lazily-created box into existence, then read it back
            // through the raw derived key — the same key the singleton slot
            // would derive, because one facade name owns one slot key
            // regardless of lifetime.
            expect(slot.isBound()).toBe(false);

            const globalRecord = globalThis as Record<PropertyKey, unknown>;
            const recipeBox = globalRecord[Symbol.for("app.facades.billing.cart-totals")] as
                | { readonly boundRecipe: unknown }
                | undefined;

            expect(recipeBox).toBeDefined();
            expect(recipeBox?.boundRecipe).toBeNull();
        });

        test("an empty facadeName is rejected with the typed error naming the field — and this slot kind as the source", () => {
            let thrown: unknown = null;

            try
            {
                RequestScopedServiceSlot.forFacade<ScopedSession>({ facadeName: "  ", module: "Billing" });
            }
            catch (constructionError)
            {
                thrown = constructionError;
            }

            expect(thrown).toBeInstanceOf(InvalidFacadeSlotNameError);

            const nameError = thrown as InvalidFacadeSlotNameError;
            expect(nameError.fieldName).toBe("facadeName");
            expect(nameError.slotKind).toBe("RequestScopedServiceSlot");
            // The message names the primitive that rejected the name, not
            // the singleton sibling.
            expect(nameError.message).toContain("RequestScopedServiceSlot.forFacade received a facadeName");
        });

        test("the derived not-bound message teaches the two-argument recipe bind, not the singleton bind shape", async () => {
            const slot = makeTrackedFacadeSlot<ScopedSession>("Cart", "Billing");

            const thrown = await captureRejection(
                runInTestRequestScope(async () => slot.get())
            );

            expect(thrown).toBeInstanceOf(GlobalServiceNotBoundError);
            expect((thrown as GlobalServiceNotBoundError).message).toBe(
                "Cart.* was used before its backing service was bound. " +
                "Bind it in the owning module's boot() with Cart.bind(YourService, container) " +
                "after registering the service request-scoped in register()."
            );
        });

        test("a facade name already claimed by the singleton slot kind fails loud on every access — never a cross-shape read", async () => {
            // One facade name owns one slot key and one lifetime. Backing
            // the same name with both primitives is a wiring bug, and the
            // two box shapes are incompatible — so any access through the
            // second claimant surfaces the collision as a typed error
            // rather than reading across shapes.
            const singletonTwin = GlobalServiceSlot.forFacade<ScopedSession>({
                facadeName: "Collide",
                module: "Billing",
            });
            slotResets.push(() => singletonTwin.reset());
            singletonTwin.bind(new ScopedSession());

            const requestScopedTwin = RequestScopedServiceSlot.forFacade<ScopedSession>({
                facadeName: "Collide",
                module: "Billing",
            });

            let thrown: unknown = null;

            try
            {
                requestScopedTwin.isBound();
            }
            catch (collisionThrown)
            {
                thrown = collisionThrown;
            }

            expect(thrown).toBeInstanceOf(SlotKindCollisionError);

            const collisionError = thrown as SlotKindCollisionError;
            expect(collisionError.expectedSlotKind).toBe("RequestScopedServiceSlot");
            expect(collisionError.foundSlotKind).toBe("GlobalServiceSlot");
            expect(collisionError.message).toContain("one facade name owns one slot key and one lifetime");

            // get() surfaces the same collision — it beats the not-bound
            // read, because the key's state belongs to the other kind.
            const thrownFromGet = await captureRejection(requestScopedTwin.get());
            expect(thrownFromGet).toBeInstanceOf(SlotKindCollisionError);
        });
    });

    describe("forFacade — the declared-lifetime marker", () => {
        test("accepts the matching Lifetime.REQUEST_SCOPED marker", () => {
            const slot = RequestScopedServiceSlot.forFacade<ScopedSession>({
                facadeName: "MarkedSession",
                module: "Billing",
                lifetime: Lifetime.REQUEST_SCOPED,
            });
            slotResets.push(() => slot.reset());

            expect(slot.isBound()).toBe(false);
        });

        test("a singleton marker forced past the literal types is rejected with FacadeLifetimeMismatchError naming both sides", () => {
            let thrown: unknown = null;

            try
            {
                RequestScopedServiceSlot.forFacade<ScopedSession>({
                    facadeName: "Cart",
                    module: "Billing",
                    // @ts-expect-error — the option type only admits Lifetime.REQUEST_SCOPED;
                    // forcing the singleton literal past it proves the runtime guard.
                    lifetime: Lifetime.SINGLETON,
                });
            }
            catch (constructionError)
            {
                thrown = constructionError;
            }

            expect(thrown).toBeInstanceOf(FacadeLifetimeMismatchError);

            const mismatchError = thrown as FacadeLifetimeMismatchError;
            expect(mismatchError.slotKind).toBe("RequestScopedServiceSlot");
            expect(mismatchError.expectedLifetime).toBe(Lifetime.REQUEST_SCOPED);
            expect(mismatchError.declaredLifetime).toBe(Lifetime.SINGLETON);
            expect(mismatchError.message).toContain("pairs with the 'request-scoped' lifetime");
        });
    });

    describe("bind — the boot-time recipe guard", () => {
        test("accepts a class token registered with container.requestScoped", () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.classToken");

            slot.bind(ScopedSession, container);

            expect(slot.isBound()).toBe(true);
        });

        test("accepts a string token registered with bindFactoryRequestScoped", () => {
            const container = createTestServiceContainer();
            container.bindFactoryRequestScoped("ScopedByFactory", () => ({ factoryTag: Symbol("factory-made") }));

            const slot = makeTrackedSlot<{ factoryTag: symbol }>("voltis.test.requestScopedSlot.stringToken");

            slot.bind("ScopedByFactory", container);

            expect(slot.isBound()).toBe(true);
        });

        test("rejects a singleton registration — the mismatch error names the actual lifetime and the fix", () => {
            const container = createTestServiceContainer();
            container.singleton(ScopedSession, ScopedSession);

            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.singletonMismatch");

            let thrown: unknown = null;

            try
            {
                slot.bind(ScopedSession, container);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(RequestScopedLifetimeMismatchError);

            const mismatchError = thrown as RequestScopedLifetimeMismatchError;
            expect(mismatchError.actualLifetime).toBe(Lifetime.SINGLETON);
            // The rejection comes from the registered-lifetime branch, not
            // the no-registration branch.
            expect(mismatchError.message).toContain("registered with the 'singleton' lifetime");
            expect(mismatchError.message).toContain("container.requestScoped(...)");
            expect(slot.isBound()).toBe(false);
        });

        test("rejects a transient registration (container.bind) with the same registered-lifetime branch", () => {
            const container = createTestServiceContainer();
            container.bind(ScopedSession, ScopedSession);

            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.transientMismatch");

            let thrown: unknown = null;

            try
            {
                slot.bind(ScopedSession, container);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(RequestScopedLifetimeMismatchError);
            expect((thrown as RequestScopedLifetimeMismatchError).actualLifetime).toBe(Lifetime.TRANSIENT);
            expect((thrown as Error).message).toContain("registered with the 'transient' lifetime");
        });

        test("rejects a singleton factory registration — factory lifetimes are read too", () => {
            const container = createTestServiceContainer();
            container.bindFactorySingleton("SingletonByFactory", () => ({ factoryTag: Symbol("one") }));

            const slot = makeTrackedSlot<{ factoryTag: symbol }>("voltis.test.requestScopedSlot.factoryMismatch");

            let thrown: unknown = null;

            try
            {
                slot.bind("SingletonByFactory", container);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(RequestScopedLifetimeMismatchError);
            expect((thrown as RequestScopedLifetimeMismatchError).actualLifetime).toBe(Lifetime.SINGLETON);
        });

        test("rejects an unregistered token via the no-registration branch — actualLifetime is null", () => {
            const container = createTestServiceContainer();
            const slot = makeTrackedSlot<UnregisteredService>("voltis.test.requestScopedSlot.unregistered");

            let thrown: unknown = null;

            try
            {
                slot.bind(UnregisteredService, container);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(RequestScopedLifetimeMismatchError);

            const mismatchError = thrown as RequestScopedLifetimeMismatchError;
            expect(mismatchError.actualLifetime).toBeNull();
            // The distinct branch: no registration at all, not a wrong one.
            expect(mismatchError.message).toContain("no registration for");
            expect(mismatchError.message).toContain("container.requestScoped(...)");
        });

        test("a null token forced past the types fails loud with this slot kind's bind message", () => {
            const container = createTestServiceContainer();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.nullToken");

            let thrown: unknown = null;

            try
            {
                // @ts-expect-error — deliberately passing null past the non-nullable token parameter.
                slot.bind(null, container);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(NullServiceBindError);

            const nullBindError = thrown as NullServiceBindError;
            expect(nullBindError.receivedValue).toBe("null");
            expect(nullBindError.slotKind).toBe("RequestScopedServiceSlot");
            expect(nullBindError.message).toContain("RequestScopedServiceSlot.bind received null");
            expect(slot.isBound()).toBe(false);
        });

        test("an undefined container forced past the types fails the same way", () => {
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.nullContainer");

            let thrown: unknown = null;

            try
            {
                // @ts-expect-error — deliberately passing undefined past the non-nullable container parameter.
                slot.bind(ScopedSession, undefined);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(NullServiceBindError);
            expect((thrown as NullServiceBindError).receivedValue).toBe("undefined");
            expect((thrown as NullServiceBindError).slotKind).toBe("RequestScopedServiceSlot");
        });
    });

    describe("get — resolution through the active frame", () => {
        test("two gets within one frame return the SAME instance — the per-request store memoises", async () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.memoised");
            slot.bind(ScopedSession, container);

            await runInTestRequestScope(async () => {
                const firstRead = await slot.get();
                const secondRead = await slot.get();

                expect(secondRead).toBe(firstRead);
            });
        });

        test("gets in two sequential frames return DIFFERENT instances — one instance per invocation", async () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.perFrame");
            slot.bind(ScopedSession, container);

            const firstFrameInstance = await runInTestRequestScope(async () => slot.get());
            const secondFrameInstance = await runInTestRequestScope(async () => slot.get());

            expect(firstFrameInstance).not.toBe(secondFrameInstance);
            expect(firstFrameInstance.sessionTag).not.toBe(secondFrameInstance.sessionTag);
        });

        test("a direct container.resolve with the frame's store and a slot get agree on one instance — the hybrid contract", async () => {
            // A singleton service consulting the frame (the hybrid facade
            // shape) and a request-scoped facade must observe the same
            // per-request instance — ambient access is an access style,
            // never a second instance.
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.hybridAgreement");
            slot.bind(ScopedSession, container);

            const frameStore = container.createRequestScopedInstanceStore();

            await runInTestRequestScope(
                async () => {
                    const throughSlot = await slot.get();
                    const throughContainer = await container.resolve(ScopedSession, frameStore);

                    expect(throughContainer).toBe(throughSlot);
                },
                { store: frameStore }
            );
        });

        test("two interleaved concurrent frames never observe each other's instance", async () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.concurrent");
            slot.bind(ScopedSession, container);

            const firstObservations: ScopedSession[] = [];
            const secondObservations: ScopedSession[] = [];

            await Promise.all([
                runInTestRequestScope(async () => {
                    firstObservations.push(await slot.get());
                    await waitMilliseconds(1);
                    firstObservations.push(await slot.get());
                    await waitMilliseconds(10);
                    firstObservations.push(await slot.get());
                }),
                runInTestRequestScope(async () => {
                    secondObservations.push(await slot.get());
                    await waitMilliseconds(5);
                    secondObservations.push(await slot.get());
                    await waitMilliseconds(1);
                    secondObservations.push(await slot.get());
                }),
            ]);

            const firstInstance = firstObservations[0] as ScopedSession;
            const secondInstance = secondObservations[0] as ScopedSession;

            expect(firstObservations).toEqual([firstInstance, firstInstance, firstInstance]);
            expect(secondObservations).toEqual([secondInstance, secondInstance, secondInstance]);
            expect(firstInstance).not.toBe(secondInstance);
        });
    });

    describe("get — the three unavailability modes fail loud, each with its own error", () => {
        test("an unbound slot fails with the not-bound error even inside an active frame — recipe presence is checked first", async () => {
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.unboundInFrame");

            const thrown = await captureRejection(
                runInTestRequestScope(async () => slot.get())
            );

            // The not-bound error, not a scope error: an active frame cannot
            // compensate for boot never wiring the recipe.
            expect(thrown).toBeInstanceOf(GlobalServiceNotBoundError);
            expect(thrown).not.toBeInstanceOf(NoActiveRequestScopeError);
        });

        test("a bound slot read outside any frame fails with NoActiveRequestScopeError naming the facade surface", async () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedFacadeSlot<ScopedSession>("Cart", "Billing");
            slot.bind(ScopedSession, container);

            const thrown = await captureRejection(slot.get());

            expect(thrown).toBeInstanceOf(NoActiveRequestScopeError);

            const scopeError = thrown as NoActiveRequestScopeError;
            expect(scopeError.accessDescription).toBe("Cart.*");
            expect(scopeError.message).toContain("Cart.* was called outside an active request scope");
            // The remedy for out-of-band callers is part of the contract.
            expect(scopeError.message).toContain("container.runInScope(...)");
        });

        test("a bound slot read inside a frame whose store is disposed fails with RequestScopeEndedError naming the settled scope", async () => {
            // The ended-scope contract: a frame outlives its store when work
            // continues past the request's settlement — a fire-and-forget
            // continuation, never a streaming producer (those keep a live
            // store until the stream settles). The read must explain the
            // settled scope, not throw the bare store error or resolve fresh.
            const container = createContainerWithScopedSession();
            const slot = makeTrackedFacadeSlot<ScopedSession>("Cart", "Billing");
            slot.bind(ScopedSession, container);

            const frameStore = container.createRequestScopedInstanceStore();

            const thrown = await captureRejection(
                RequestScope.run(
                    {
                        requestScopedInstanceStore: frameStore,
                        channel: RequestScopeChannel.TEST,
                        channelContext: {},
                        parentFrame: null,
                    },
                    async () => {
                        frameStore.dispose({ outcome: "completed" });
                        return slot.get();
                    }
                )
            );

            expect(thrown).toBeInstanceOf(RequestScopeEndedError);

            const endedError = thrown as RequestScopeEndedError;
            expect(endedError.serviceLabel).toBe("Cart.*");
            expect(endedError.message).toContain("was read after its request scope ended");
            expect(endedError.message).toContain("work that outlived the request");
        });
    });

    describe("tryGet — the soft read", () => {
        test("returns null across all three unavailability modes — unbound, no frame, ended scope", async () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.tryGetModes");

            // Mode 1: no recipe bound (inside a frame).
            const whileUnbound = await runInTestRequestScope(async () => slot.tryGet());
            expect(whileUnbound).toBeNull();

            slot.bind(ScopedSession, container);

            // Mode 2: recipe bound, no active frame.
            expect(await slot.tryGet()).toBeNull();

            // Mode 3: recipe bound, frame active, store already disposed.
            const disposedStore = container.createRequestScopedInstanceStore();
            disposedStore.dispose({ outcome: "completed" });

            const withEndedScope = await runInTestRequestScope(async () => slot.tryGet(), { store: disposedStore });
            expect(withEndedScope).toBeNull();
        });

        test("returns the same live instance get would — the soft read shares the memoised resolution", async () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.tryGetLive");
            slot.bind(ScopedSession, container);

            await runInTestRequestScope(async () => {
                const throughGet = await slot.get();
                const throughTryGet = await slot.tryGet();

                expect(throughTryGet).toBe(throughGet);
            });
        });

        test("resolution failures still propagate — tryGet rejects with the construction error rather than reading as unavailable", async () => {
            // tryGet's null is reserved for the three UNAVAILABILITY modes;
            // a service whose construction throws is broken, not absent. A
            // catch-and-return-null around the resolve — the natural-looking
            // "make tryGet consistent" refactor — would convert a real
            // construction error into a silent null that userland only meets
            // later as a downstream null-dereference far from the cause.
            const container = createTestServiceContainer();
            const constructionFailure = new Error("ExplodingService could not be constructed.");

            container.bindFactoryRequestScoped<object>("ExplodingService", (): object => {
                throw constructionFailure;
            });

            const slot = makeTrackedSlot<object>("voltis.test.requestScopedSlot.tryGetPropagation");
            slot.bind("ExplodingService", container);

            const thrown = await captureRejection(
                runInTestRequestScope(async () => slot.tryGet())
            );

            // The exact error the factory threw, by identity — not wrapped,
            // not softened to null.
            expect(thrown).toBe(constructionFailure);
        });
    });

    describe("the shared serve-time write seal", () => {
        test("GlobalServiceSlot.sealBinds seals this slot's bind — the error names RequestScopedServiceSlot", () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.sealedBind");
            GlobalServiceSlot.sealBinds();

            let thrown: unknown = null;

            try
            {
                slot.bind(ScopedSession, container);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(SlotSealedError);

            const sealedError = thrown as SlotSealedError;
            expect(sealedError.attemptedAction).toBe("bind");
            expect(sealedError.slotKind).toBe("RequestScopedServiceSlot");
            expect(sealedError.message).toContain("RequestScopedServiceSlot.bind was called");
        });

        test("reset is sealed too, and reads stay available — the seal protects wiring, not use", async () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.sealedReads");
            slot.bind(ScopedSession, container);

            GlobalServiceSlot.sealBinds();

            let thrown: unknown = null;

            try
            {
                slot.reset();
            }
            catch (resetError)
            {
                thrown = resetError;
            }

            expect(thrown).toBeInstanceOf(SlotSealedError);
            expect((thrown as SlotSealedError).attemptedAction).toBe("reset");

            // Reads are unaffected while sealed — in-flight requests keep
            // resolving through the recipe bound at boot.
            const resolvedWhileSealed = await runInTestRequestScope(async () => slot.get());
            expect(resolvedWhileSealed).toBeInstanceOf(ScopedSession);
        });

        test("unsealBinds reopens the write surface for both verbs", () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.unsealed");

            GlobalServiceSlot.sealBinds();
            GlobalServiceSlot.unsealBinds();

            expect(() => slot.bind(ScopedSession, container)).not.toThrow();
            expect(() => slot.reset()).not.toThrow();
        });
    });

    describe("reset and rebind", () => {
        test("reset returns the slot to unbound, and a fresh bind installs a new recipe", async () => {
            const firstContainer = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.rebind");
            slot.bind(ScopedSession, firstContainer);

            slot.reset();
            expect(slot.isBound()).toBe(false);

            const afterReset = await captureRejection(
                runInTestRequestScope(async () => slot.get())
            );
            expect(afterReset).toBeInstanceOf(GlobalServiceNotBoundError);

            const secondContainer = createContainerWithScopedSession();
            slot.bind(ScopedSession, secondContainer);

            const resolvedAfterRebind = await runInTestRequestScope(async () => slot.get());
            expect(resolvedAfterRebind).toBeInstanceOf(ScopedSession);
        });

        test("isBound reports recipe presence regardless of frame state — bind-state, not readability", () => {
            const container = createContainerWithScopedSession();
            const slot = makeTrackedSlot<ScopedSession>("voltis.test.requestScopedSlot.isBound");

            expect(slot.isBound()).toBe(false);

            slot.bind(ScopedSession, container);

            expect(slot.isBound()).toBe(true);
            runInTestRequestScope(() => {
                expect(slot.isBound()).toBe(true);
            });
        });
    });
});
