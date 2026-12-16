import { afterEach, describe, expect, test } from "bun:test";

import { FacadeLifetimeMismatchError } from "#voltis/modules/Container/GlobalSlots/Errors/FacadeLifetimeMismatchError";
import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { InvalidFacadeSlotNameError } from "#voltis/modules/Container/GlobalSlots/Errors/InvalidFacadeSlotNameError";
import { NullServiceBindError } from "#voltis/modules/Container/GlobalSlots/Errors/NullServiceBindError";
import { SlotSealedError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";
import { SlotKindCollisionError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotKindCollisionError";
import { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { GlobalServiceSlotOptions } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { RequestScopedServiceSlot } from "#voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";

/**
 * `GlobalServiceSlot` is the storage primitive behind every framework
 * global accessor (`Global<X>Accessor.ts`) and the facades and helpers
 * built on them (`Hash.*`, `log()`, `app()`, …). These tests pin its
 * three load-bearing contracts:
 *
 *  1. The lifecycle (bind / get / tryGet / isBound / reset), including
 *     the fail-loud `get()` path and its exact message shape — the
 *     migrated accessors rely on `serviceLabel + " " + bootHint`
 *     staying byte-identical to their historical messages.
 *  2. The cross-bundle sharing contract: two slot instances built with
 *     the SAME `slotKey` must share state, because a bundled framework
 *     and a dynamically-imported workspace copy each construct their
 *     own instance yet must observe one binding.
 *  3. The `null`-is-unbound sentinel: falsy-but-valid services (0,
 *     "", false) must bind and read back — only `null` means unbound.
 *
 * Slots live on `globalThis` and persist across test files in Bun's
 * single worker, so every slot created here is tracked and reset after
 * each test.
 */

class StubService
{
    public constructor(public readonly instanceTag: string) {}
}

const TEST_SERVICE_LABEL = "stubService() / StubService";
const TEST_BOOT_HINT = "was used before the test bound a stub service. Bind one with slot.bind(...) first.";

const slotResets: Array<() => void> = [];

function makeTrackedSlot<ServiceType extends {}>(options: GlobalServiceSlotOptions): GlobalServiceSlot<ServiceType>
{
    const slot = new GlobalServiceSlot<ServiceType>(options);
    slotResets.push(() => slot.reset());

    return slot;
}

function makeStubServiceSlot(slotKey: string): GlobalServiceSlot<StubService>
{
    return makeTrackedSlot<StubService>({
        slotKey: slotKey,
        serviceLabel: TEST_SERVICE_LABEL,
        bootHint: TEST_BOOT_HINT,
    });
}

function makeTrackedFacadeSlot(facadeName: string, moduleName: string): GlobalServiceSlot<StubService>
{
    const slot = GlobalServiceSlot.forFacade<StubService>({ facadeName: facadeName, module: moduleName });
    slotResets.push(() => slot.reset());

    return slot;
}

describe("GlobalServiceSlot (cross-bundle global slot primitive)", () =>
{
    afterEach(function resetEveryTrackedSlot()
    {
        // Unseal first — a test that sealed the write surface and then
        // failed must not leave every reset below throwing.
        GlobalServiceSlot.unsealBinds();

        for (const resetTrackedSlot of slotResets)
        {
            resetTrackedSlot();
        }

        slotResets.length = 0;
    });

    describe("lifecycle", () =>
    {
        test("a fresh slot is unbound: isBound is false and tryGet returns null", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.fresh");

            expect(slot.isBound()).toBe(false);
            expect(slot.tryGet()).toBe(null);
        });

        test("bind publishes the service so get and tryGet return that same instance (identity, not a copy)", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.bind");
            const service = new StubService("first");

            slot.bind(service);

            expect(slot.isBound()).toBe(true);
            expect(slot.get()).toBe(service);
            expect(slot.tryGet()).toBe(service);
        });

        test("rebinding replaces the previously bound service — the swap is observable on the next get", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.rebind");
            const firstService = new StubService("first");
            const secondService = new StubService("second");

            slot.bind(firstService);
            slot.bind(secondService);

            expect(slot.get()).toBe(secondService);
            expect(slot.get()).not.toBe(firstService);
        });

        test("reset returns the slot to unbound: isBound flips back to false and tryGet returns null", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.reset");
            slot.bind(new StubService("bound"));

            slot.reset();

            expect(slot.isBound()).toBe(false);
            expect(slot.tryGet()).toBe(null);
        });

        test("reset on a never-bound slot is idempotent (no throw)", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.resetIdempotent");

            expect(() => slot.reset()).not.toThrow();
        });
    });

    describe("fail-loud get()", () =>
    {
        test("get on an unbound slot throws GlobalServiceNotBoundError — and the rejection comes from the typed error, not a bare Error", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.failLoud");

            let thrown: unknown = null;
            try
            {
                slot.get();
            }
            catch (getError)
            {
                thrown = getError;
            }

            expect(thrown).toBeInstanceOf(GlobalServiceNotBoundError);
            expect(thrown).toBeInstanceOf(Error);
            expect((thrown as Error).name).toBe("GlobalServiceNotBoundError");
        });

        test("the not-bound message is the single-space join of serviceLabel and bootHint — the byte-preservation contract migrated accessors rely on", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.messageJoin");

            let thrown: unknown = null;
            try
            {
                slot.get();
            }
            catch (getError)
            {
                thrown = getError;
            }

            expect((thrown as Error).message).toBe(`${TEST_SERVICE_LABEL} ${TEST_BOOT_HINT}`);
            expect((thrown as Error).message).toContain(TEST_SERVICE_LABEL);
            expect((thrown as Error).message).toContain(TEST_BOOT_HINT);
        });

        test("the error exposes the serviceLabel it was raised for, and the class carries its minification-safe displayName", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.errorFields");

            let thrown: unknown = null;
            try
            {
                slot.get();
            }
            catch (getError)
            {
                thrown = getError;
            }

            expect((thrown as GlobalServiceNotBoundError).serviceLabel).toBe(TEST_SERVICE_LABEL);
            expect(GlobalServiceNotBoundError.displayName).toBe("GlobalServiceNotBoundError");
        });

        test("after a bind-then-reset cycle, get fails loud again with the same typed error", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.failLoudAfterReset");
            slot.bind(new StubService("bound"));
            slot.reset();

            expect(() => slot.get()).toThrow(GlobalServiceNotBoundError);
        });
    });

    describe("cross-bundle contract (Symbol.for slot sharing)", () =>
    {
        // A bundled framework and a dynamically-imported workspace copy
        // each construct their own GlobalServiceSlot instance for the
        // same accessor. Two separately constructed instances with one
        // slotKey stand in for those two module copies.

        test("two slot instances constructed with the same slotKey share one binding", () =>
        {
            const slotKey = "voltis.test.globalServiceSlot.sharedKey";
            const bundleCopy = makeStubServiceSlot(slotKey);
            const workspaceCopy = makeStubServiceSlot(slotKey);
            const service = new StubService("shared");

            bundleCopy.bind(service);

            expect(workspaceCopy.isBound()).toBe(true);
            expect(workspaceCopy.get()).toBe(service);
        });

        test("a reset through one instance is observed by the other — the whole slot is shared, not just reads", () =>
        {
            const slotKey = "voltis.test.globalServiceSlot.sharedReset";
            const bundleCopy = makeStubServiceSlot(slotKey);
            const workspaceCopy = makeStubServiceSlot(slotKey);
            bundleCopy.bind(new StubService("shared"));

            workspaceCopy.reset();

            expect(bundleCopy.isBound()).toBe(false);
            expect(bundleCopy.tryGet()).toBe(null);
        });

        test("the binding lives at globalThis[Symbol.for(slotKey)] as a { boundService } box", () =>
        {
            // The literal key + box shape are pinned deliberately: a
            // refactor that renamed either would silently break
            // cross-bundle sharing without failing any single-bundle
            // behaviour test.
            const slotKey = "voltis.test.globalServiceSlot.boxShape";
            const slot = makeStubServiceSlot(slotKey);
            const service = new StubService("boxed");

            slot.bind(service);

            const box = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for(slotKey)
            ] as { slotKind: string; boundService: StubService | null };

            expect(box).toBeDefined();
            expect(box.boundService).toBe(service);
            // The slot-kind stamp is part of the cross-bundle contract too:
            // it is what lets a key collision with the request-scoped
            // sibling fail loud instead of reading across box shapes.
            expect(box.slotKind).toBe("GlobalServiceSlot");
        });

        test("reset deletes the globalThis key entirely, so a freshly constructed instance sees an unbound slot", () =>
        {
            const slotKey = "voltis.test.globalServiceSlot.keyDeletion";
            const slot = makeStubServiceSlot(slotKey);
            slot.bind(new StubService("bound"));

            slot.reset();

            const globalRecord = globalThis as Record<PropertyKey, unknown>;
            expect(globalRecord[Symbol.for(slotKey)]).toBeUndefined();

            const freshInstance = makeStubServiceSlot(slotKey);
            expect(freshInstance.isBound()).toBe(false);
        });
    });

    describe("forFacade — the derived userland-facade constructor", () =>
    {
        test("derives the app.facades.<module>.<facade> slot key — observable at the expected Symbol.for key on globalThis", () =>
        {
            const slot = makeTrackedFacadeSlot("Cart", "Billing");
            const service = new StubService("facade-backed");

            slot.bind(service);

            const box = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("app.facades.billing.cart")
            ] as { boundService: StubService | null };

            expect(box).toBeDefined();
            expect(box.boundService).toBe(service);
        });

        test("kebab-cases multi-word names on both segments — CartTotals in Billing lands at app.facades.billing.cart-totals", () =>
        {
            const slot = makeTrackedFacadeSlot("CartTotals", "Billing");
            slot.bind(new StubService("kebabbed"));

            const box = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("app.facades.billing.cart-totals")
            ] as { boundService: StubService | null } | undefined;

            expect(box?.boundService).toBeInstanceOf(StubService);
        });

        test("a single-word module name meets its lowercase spelling on one slot — the case fold pinned in isolation", () =>
        {
            // For a single-word name, hump-splitting is a no-op, so only
            // the lowercase fold makes these two spellings meet. The full
            // generator/hand-written convergence — where hump-splitting
            // is load-bearing — is pinned by the multi-word sibling below.
            const pascalCaseSlot = makeTrackedFacadeSlot("Cart", "Billing");
            const kebabCaseSlot = makeTrackedFacadeSlot("Cart", "billing");
            const service = new StubService("shared-across-spellings");

            pascalCaseSlot.bind(service);

            expect(kebabCaseSlot.get()).toBe(service);
        });

        test("multi-word module names hump-split in the key — hand-written 'UserAccounts' and the generator's pre-kebabbed 'user-accounts' share one slot", () =>
        {
            // Regression: a generation-time pre-pass that mashed humps
            // ('useraccounts') would derive a different key than this
            // hand-written form, silently splitting one facade's state
            // across two slots.
            const handWrittenSlot = makeTrackedFacadeSlot("Cart", "UserAccounts");
            const generatorEmittedSlot = makeTrackedFacadeSlot("Cart", "user-accounts");
            const service = new StubService("converged");

            handWrittenSlot.bind(service);

            expect(generatorEmittedSlot.get()).toBe(service);

            const box = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("app.facades.user-accounts.cart")
            ] as { boundService: StubService | null };

            expect(box.boundService).toBe(service);
        });

        test("unicode letters survive the segments — 'Ökonomie' keys as ökonomie instead of losing letters", () =>
        {
            const slot = makeTrackedFacadeSlot("Ökonomie", "Billing");
            slot.bind(new StubService("unicode"));

            const box = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("app.facades.billing.ökonomie")
            ] as { boundService: StubService | null } | undefined;

            expect(box?.boundService).toBeInstanceOf(StubService);
        });

        test("same-shape names differing only in a non-ASCII letter stay on distinct slots — no silent collision", () =>
        {
            // Regression: an ASCII-only splitter deleted the accented
            // letter, keying both of these to app.facades.billing.pr-ferenzen
            // and letting one facade's bind overwrite the other's.
            const firstSlot = makeTrackedFacadeSlot("Präferenzen", "Billing");
            const secondSlot = makeTrackedFacadeSlot("Prüferenzen", "Billing");

            firstSlot.bind(new StubService("first"));

            expect(secondSlot.isBound()).toBe(false);
        });

        test("composed and decomposed spellings of one name share a slot — segments are NFC-normalised", () =>
        {
            // U+00E4 (precomposed ä) and a + U+0308 (combining diaeresis)
            // spell the same name in different encodings; without NFC they
            // would split one facade's state across two slots. Escapes pin
            // the byte forms — as raw characters the two literals are
            // visually identical in source.
            const precomposedName = "Pr\u00E4ferenzen";
            const decomposedName = "Pra\u0308ferenzen";
            expect(precomposedName).not.toBe(decomposedName);

            const precomposedSlot = makeTrackedFacadeSlot(precomposedName, "Billing");
            const decomposedSlot = makeTrackedFacadeSlot(decomposedName, "Billing");
            const service = new StubService("nfc");

            precomposedSlot.bind(service);

            expect(decomposedSlot.get()).toBe(service);
        });

        test("the not-bound message is framework-derived: <FacadeName>.* plus the standard bind-it-in-boot hint", () =>
        {
            const slot = makeTrackedFacadeSlot("Cart", "Billing");

            let thrown: unknown = null;
            try
            {
                slot.get();
            }
            catch (getError)
            {
                thrown = getError;
            }

            expect(thrown).toBeInstanceOf(GlobalServiceNotBoundError);
            expect((thrown as Error).message).toBe(
                "Cart.* was used before its backing service was bound. " +
                "Bind it in the owning module's boot() with Cart.bind(...)."
            );
        });

        test("an empty facadeName is rejected with the typed error naming the field — and the rejection comes from the facadeName check, not the module check", () =>
        {
            let thrown: unknown = null;
            try
            {
                GlobalServiceSlot.forFacade<StubService>({ facadeName: "", module: "Billing" });
            }
            catch (constructionError)
            {
                thrown = constructionError;
            }

            expect(thrown).toBeInstanceOf(InvalidFacadeSlotNameError);
            expect((thrown as InvalidFacadeSlotNameError).fieldName).toBe("facadeName");
            expect((thrown as InvalidFacadeSlotNameError).receivedValue).toBe("");
            expect((thrown as Error).message).toContain("facadeName");
            expect((thrown as Error).message).toContain('""');
            expect(InvalidFacadeSlotNameError.displayName).toBe("InvalidFacadeSlotNameError");
        });

        test("a module with no alphanumeric characters is rejected with the typed error echoing the offending raw value", () =>
        {
            let thrown: unknown = null;
            try
            {
                GlobalServiceSlot.forFacade<StubService>({ facadeName: "Cart", module: "🙂" });
            }
            catch (constructionError)
            {
                thrown = constructionError;
            }

            expect(thrown).toBeInstanceOf(InvalidFacadeSlotNameError);
            expect((thrown as InvalidFacadeSlotNameError).fieldName).toBe("module");
            expect((thrown as InvalidFacadeSlotNameError).receivedValue).toBe("🙂");
            // The message identifies the caller's actual input, JSON-escaped.
            expect((thrown as Error).message).toContain('"🙂"');
        });
    });

    describe("forFacade — the declared-lifetime marker", () =>
    {
        // Generated facades carry `public static readonly lifetime = Lifetime.…`
        // and pass it into forFacade, so the marker and the slot primitive are
        // two spellings of ONE declaration. The literal option type rejects a
        // mismatch at compile time; these cases pin the runtime guard that
        // catches plain-JavaScript callers and values forced past a cast.

        test("a matching Lifetime.SINGLETON marker changes nothing — the derived key is identical to an unmarked call", () =>
        {
            const markedSlot = GlobalServiceSlot.forFacade<StubService>({
                facadeName: "MarkedCart",
                module: "Billing",
                lifetime: Lifetime.SINGLETON,
            });
            slotResets.push(() => markedSlot.reset());

            const boundService = new StubService("marked");
            markedSlot.bind(boundService);

            // An unmarked slot for the same facade/module names reads the
            // same binding — proving the marker is validation only, never
            // part of the key derivation.
            const unmarkedTwin = makeTrackedFacadeSlot("MarkedCart", "Billing");
            expect(unmarkedTwin.get()).toBe(boundService);
        });

        test("a request-scoped marker forced past the literal types is rejected with FacadeLifetimeMismatchError naming both sides", () =>
        {
            let thrown: unknown = null;

            try
            {
                GlobalServiceSlot.forFacade<StubService>({
                    facadeName: "Cart",
                    module: "Billing",
                    // @ts-expect-error — the option type only admits Lifetime.SINGLETON;
                    // forcing the request-scoped literal past it proves the runtime guard.
                    lifetime: Lifetime.REQUEST_SCOPED,
                });
            }
            catch (constructionError)
            {
                thrown = constructionError;
            }

            expect(thrown).toBeInstanceOf(FacadeLifetimeMismatchError);

            const mismatchError = thrown as FacadeLifetimeMismatchError;
            expect(mismatchError.facadeName).toBe("Cart");
            expect(mismatchError.slotKind).toBe("GlobalServiceSlot");
            expect(mismatchError.expectedLifetime).toBe(Lifetime.SINGLETON);
            expect(mismatchError.declaredLifetime).toBe(Lifetime.REQUEST_SCOPED);
            // The rejection comes from the marker guard, not the name checks.
            expect(mismatchError.message).toContain("pairs with the 'singleton' lifetime");
            expect(mismatchError.message).toContain("GlobalServiceSlot.forFacade");
        });
    });

    describe("the serve-time write seal", () =>
    {
        // Application.run() seals the write surface once the server is
        // accepting requests; shutdown()'s settle (and the test sweep in
        // FrameworkGlobalsReset) reopens it. Reads stay available — the
        // seal protects in-flight requests from swaps, not from use.

        test("a sealed slot rejects bind with the typed error naming the slot and the action", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.sealedBind");
            GlobalServiceSlot.sealBinds();

            let thrown: unknown = null;
            try
            {
                slot.bind(new StubService("too-late"));
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(SlotSealedError);
            expect((thrown as SlotSealedError).attemptedAction).toBe("bind");
            expect((thrown as SlotSealedError).serviceLabel).toBe(TEST_SERVICE_LABEL);
            expect((thrown as Error).message).toContain("while the application is serving");
            expect(SlotSealedError.displayName).toBe("SlotSealedError");
        });

        test("a sealed slot rejects reset with the typed error — clearing mid-serve is as unsafe as swapping", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.sealedReset");
            slot.bind(new StubService("bound-before-serving"));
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
            expect(slot.isBound()).toBe(true);
        });

        test("reads are unaffected while sealed — get, tryGet, and isBound keep serving the bound instance", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.sealedReads");
            const service = new StubService("readable-while-sealed");
            slot.bind(service);
            GlobalServiceSlot.sealBinds();

            expect(slot.get()).toBe(service);
            expect(slot.tryGet()).toBe(service);
            expect(slot.isBound()).toBe(true);
        });

        test("unsealBinds reopens the write surface — bind and reset work again", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.unseal");
            GlobalServiceSlot.sealBinds();
            GlobalServiceSlot.unsealBinds();

            const service = new StubService("bound-after-reopen");
            slot.bind(service);
            expect(slot.get()).toBe(service);

            slot.reset();
            expect(slot.isBound()).toBe(false);
        });

        test("the seal flag is process-wide — a slot constructed after sealing is sealed too", () =>
        {
            // The flag lives on globalThis like the slots themselves, so
            // every bundle copy (proxied here by a fresh instance)
            // observes one seal state.
            GlobalServiceSlot.sealBinds();
            const constructedWhileSealed = makeStubServiceSlot("voltis.test.globalServiceSlot.sealedLateConstruction");

            expect(() => constructedWhileSealed.bind(new StubService("late"))).toThrow(SlotSealedError);
        });
    });

    describe("slot-kind collisions", () =>
    {
        test("a key already holding request-scoped recipe state fails loud on every singleton-slot access", () =>
        {
            // Regression: this direction previously read across the foreign
            // box shape — boundService was undefined, so isBound() reported
            // true and get() RETURNED undefined instead of throwing. A
            // facade name backing both lifetimes is a wiring bug, and every
            // access must now surface it as the typed collision error.
            const recipeTwin = RequestScopedServiceSlot.forFacade<StubService>({
                facadeName: "CollideBack",
                module: "Billing",
            });
            slotResets.push(() => recipeTwin.reset());
            expect(recipeTwin.isBound()).toBe(false); // claims the key with a recipe box

            const singletonTwin = GlobalServiceSlot.forFacade<StubService>({
                facadeName: "CollideBack",
                module: "Billing",
            });

            let thrown: unknown = null;

            try
            {
                singletonTwin.get();
            }
            catch (collisionThrown)
            {
                thrown = collisionThrown;
            }

            expect(thrown).toBeInstanceOf(SlotKindCollisionError);

            const collisionError = thrown as SlotKindCollisionError;
            expect(collisionError.expectedSlotKind).toBe("GlobalServiceSlot");
            expect(collisionError.foundSlotKind).toBe("RequestScopedServiceSlot");

            // No access path degrades: bind and isBound collide identically,
            // so the colliding facade can never install state of its own.
            expect(() => singletonTwin.isBound()).toThrow(SlotKindCollisionError);
            expect(() => singletonTwin.bind(new StubService("too-late"))).toThrow(SlotKindCollisionError);
        });
    });

    describe("isolation between distinct slots", () =>
    {
        test("binding into one slot leaves a slot with a different slotKey unbound", () =>
        {
            const firstSlot = makeStubServiceSlot("voltis.test.globalServiceSlot.isolation.first");
            const secondSlot = makeStubServiceSlot("voltis.test.globalServiceSlot.isolation.second");

            firstSlot.bind(new StubService("first-only"));

            expect(firstSlot.isBound()).toBe(true);
            expect(secondSlot.isBound()).toBe(false);
            expect(secondSlot.tryGet()).toBe(null);
        });
    });

    describe("the non-nullable service contract", () =>
    {
        // The generic (`ServiceType extends {}`) rejects nullable service
        // types at compile time; the runtime guard in bind() holds the
        // same invariant against values forced past the types. Binding
        // null would read back as unbound; binding undefined would invert
        // isBound() / get().

        test("bind(null) forced past the types fails loud with the typed error naming the slot's serviceLabel — and leaves the slot unbound", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.nullBind");

            // Deliberately adversarial: the generic correctly rejects
            // null, so the invalid value is forced through unknown.
            let thrown: unknown = null;
            try
            {
                slot.bind(null as unknown as StubService);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(NullServiceBindError);
            expect((thrown as NullServiceBindError).receivedValue).toBe("null");
            expect((thrown as NullServiceBindError).serviceLabel).toBe(TEST_SERVICE_LABEL);
            expect((thrown as Error).message).toContain("GlobalServiceSlot.bind received null");
            expect(NullServiceBindError.displayName).toBe("NullServiceBindError");
            expect(slot.isBound()).toBe(false);
        });

        test("bind(undefined) forced past the types fails loud with the typed error and leaves the slot unbound", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.undefinedBind");

            // Deliberately adversarial: undefined would satisfy neither
            // the sentinel check (=== null) nor the caller's intent —
            // isBound() would report true while get() handed back
            // undefined.
            let thrown: unknown = null;
            try
            {
                slot.bind(undefined as unknown as StubService);
            }
            catch (bindError)
            {
                thrown = bindError;
            }

            expect(thrown).toBeInstanceOf(NullServiceBindError);
            expect((thrown as NullServiceBindError).receivedValue).toBe("undefined");
            expect(slot.isBound()).toBe(false);
        });

        test("a failed bind does not disturb an existing binding", () =>
        {
            const slot = makeStubServiceSlot("voltis.test.globalServiceSlot.guardPreservesBinding");
            const boundService = new StubService("survives-the-guard");
            slot.bind(boundService);

            // Deliberately adversarial cast, as above.
            expect(() => slot.bind(null as unknown as StubService)).toThrow(NullServiceBindError);
            expect(slot.get()).toBe(boundService);
        });

        test("nullable and unconstrained service types are rejected at compile time", () =>
        {
            // Type-level assertions only — the aliases carry no runtime
            // behaviour; tsc enforces each expected rejection.

            // @ts-expect-error — a null-inclusive service type defeats the unbound sentinel.
            type NullableServiceSlot = GlobalServiceSlot<StubService | null>;
            // @ts-expect-error — an undefined-inclusive service type would invert isBound()/get().
            type UndefinedServiceSlot = GlobalServiceSlot<StubService | undefined>;
            // @ts-expect-error — unknown includes null and undefined, so it is rejected too.
            type UnknownServiceSlot = GlobalServiceSlot<unknown>;

            // Reference the aliases so they are not reported unused.
            const compileTimeOnly: [NullableServiceSlot, UndefinedServiceSlot, UnknownServiceSlot] | null = null;
            expect(compileTimeOnly).toBe(null);
        });
    });

    describe("null is the only unbound sentinel", () =>
    {
        // Falsy-but-valid services must bind and read back: the
        // ValidationConfig accessor stores plain numbers, so a slot
        // that confused 0 with "unbound" would silently drop a
        // legitimate configuration value.

        test("a slot holding the number 0 is bound, and get returns 0", () =>
        {
            const slot = makeTrackedSlot<number>({
                slotKey: "voltis.test.globalServiceSlot.falsyNumber",
                serviceLabel: TEST_SERVICE_LABEL,
                bootHint: TEST_BOOT_HINT,
            });

            slot.bind(0);

            expect(slot.isBound()).toBe(true);
            expect(slot.get()).toBe(0);
            expect(slot.tryGet()).toBe(0);
        });

        test("a slot holding the empty string is bound, and get returns it", () =>
        {
            const slot = makeTrackedSlot<string>({
                slotKey: "voltis.test.globalServiceSlot.falsyString",
                serviceLabel: TEST_SERVICE_LABEL,
                bootHint: TEST_BOOT_HINT,
            });

            slot.bind("");

            expect(slot.isBound()).toBe(true);
            expect(slot.get()).toBe("");
        });

        test("a slot holding false is bound, and get returns false", () =>
        {
            const slot = makeTrackedSlot<boolean>({
                slotKey: "voltis.test.globalServiceSlot.falsyBoolean",
                serviceLabel: TEST_SERVICE_LABEL,
                bootHint: TEST_BOOT_HINT,
            });

            slot.bind(false);

            expect(slot.isBound()).toBe(true);
            expect(slot.get()).toBe(false);
        });
    });
});
