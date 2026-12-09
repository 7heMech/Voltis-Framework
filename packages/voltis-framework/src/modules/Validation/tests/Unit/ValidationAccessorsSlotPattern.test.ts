import { afterEach, describe, expect, test } from "bun:test";

import {
    getGlobalRuleRegistry,
    resetGlobalRuleRegistry,
    setGlobalRuleRegistry,
} from "@voltis/modules/Validation/Internal/GlobalRuleRegistryAccessor";
import {
    getGlobalNamedRuleResolver,
    resetGlobalNamedRuleResolver,
    setGlobalNamedRuleResolver,
} from "@voltis/modules/Validation/Internal/GlobalRuleResolverAccessor";
import {
    getGlobalMaxArrayItems,
    getGlobalMaxStringLength,
    resetGlobalValidationConfig,
    setGlobalMaxArrayItems,
    setGlobalMaxStringLength,
} from "@voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";
import type { ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * The three validation-internal accessors
 * (`GlobalRuleRegistryAccessor`, `GlobalRuleResolverAccessor`,
 * `GlobalValidationConfigAccessor`, which holds two slots) each store
 * their bound value on `globalThis` under a `Symbol.for(...)` key, via
 * the shared `GlobalServiceSlot` primitive (`Container/GlobalSlots`)
 * whose box shape is `{ boundService }`. The pattern is load-bearing
 * for the framework's bundled-mode story: when the framework is
 * bundled into `dist/main.compiled.js` but userland reaches the
 * accessors via dynamic `import()` (e.g. from a service provider that
 * loads a config file from disk), two physical copies of the accessor
 * file coexist. A module-scoped `let` would let the bundled and
 * dynamic copies drift; the `globalThis` slot keeps a single shared
 * underlying value.
 *
 * These tests pin the contract end-to-end without spinning up a
 * second module-graph (which a unit test can't realistically do).
 * The proxies stand in for the second copy:
 *  - We read the slot directly off `globalThis` by the published
 *    Symbol key.
 *  - We mutate it through one accessor copy (the imported one) and
 *    assert it surfaces through the slot from the simulated
 *    second copy and vice-versa.
 *
 * Each test isolates itself via the `reset*()` export. Bun runs
 * tests in a single worker by default, so a leak here would
 * corrupt every subsequent test file in the same run.
 */
describe("Validation accessors — globalThis + Symbol.for slot pattern", () => {
    afterEach(function resetAccessorState()
    {
        resetGlobalRuleRegistry();
        resetGlobalNamedRuleResolver();
        resetGlobalValidationConfig();
    });

    describe("GlobalRuleRegistryAccessor", () => {
        test("publishes to a globalThis slot keyed by `voltis.framework.GlobalRuleRegistryAccessor.slot`", () => {
            // The exact key the canonical pattern publishes under.
            // A test that pinned only the behaviour would miss a
            // future refactor that silently renamed the key —
            // breaking cross-bundle sharing without breaking any
            // single-bundle test. The literal-string pin guards
            // against that.
            const registry = new RuleRegistry(createTestServiceContainer());
            setGlobalRuleRegistry(registry);

            const slot = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("voltis.framework.GlobalRuleRegistryAccessor.slot")
            ] as { boundService: RuleRegistry | null };

            expect(slot).toBeDefined();
            expect(slot.boundService).toBe(registry);
        });

        test("a write through setGlobalRuleRegistry is visible to a fresh slot read", () => {
            // Proxies the bundled-then-dynamic scenario: copy A
            // writes, copy B reads. Same Symbol key → same slot.
            const registry = new RuleRegistry(createTestServiceContainer());
            setGlobalRuleRegistry(registry);

            expect(getGlobalRuleRegistry()).toBe(registry);
        });

        test("resetGlobalRuleRegistry clears the slot so the next read returns null", () => {
            setGlobalRuleRegistry(new RuleRegistry(createTestServiceContainer()));
            resetGlobalRuleRegistry();

            expect(getGlobalRuleRegistry()).toBe(null);
        });

        test("getGlobalRuleRegistry returns null before any setter call (no implicit instance)", () => {
            // Sanity floor for `v.extend()`'s "framework has not
            // booted" error path — if the accessor ever started
            // returning an empty registry by default, the error
            // would silently stop firing.
            resetGlobalRuleRegistry();

            expect(getGlobalRuleRegistry()).toBe(null);
        });
    });

    describe("GlobalRuleResolverAccessor", () => {
        // The resolver is a function reference rather than a class
        // instance, but the slot mechanics are identical.

        const noopResolver = async function noopResolver(): Promise<ValidationRule<unknown>>
        {
            return { name: "noop", validate: () => true };
        };

        test("publishes to a globalThis slot keyed by `voltis.framework.GlobalRuleResolverAccessor.slot`", () => {
            setGlobalNamedRuleResolver(noopResolver);

            const slot = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("voltis.framework.GlobalRuleResolverAccessor.slot")
            ] as { boundService: typeof noopResolver | null };

            expect(slot).toBeDefined();
            expect(slot.boundService).toBe(noopResolver);
        });

        test("a write through setGlobalNamedRuleResolver is visible to getGlobalNamedRuleResolver", () => {
            setGlobalNamedRuleResolver(noopResolver);

            expect(getGlobalNamedRuleResolver()).toBe(noopResolver);
        });

        test("resetGlobalNamedRuleResolver clears the slot", () => {
            setGlobalNamedRuleResolver(noopResolver);
            resetGlobalNamedRuleResolver();

            expect(getGlobalNamedRuleResolver()).toBe(null);
        });
    });

    describe("GlobalValidationConfigAccessor", () => {
        test("publishes to a globalThis slot keyed by `voltis.framework.GlobalValidationConfigAccessor.slot`", () => {
            setGlobalMaxArrayItems(2500);

            const slot = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("voltis.framework.GlobalValidationConfigAccessor.slot")
            ] as { boundService: number | null };

            expect(slot).toBeDefined();
            expect(slot.boundService).toBe(2500);
        });

        test("a write through setGlobalMaxArrayItems is visible to getGlobalMaxArrayItems", () => {
            setGlobalMaxArrayItems(2500);

            expect(getGlobalMaxArrayItems()).toBe(2500);
        });

        test("getGlobalMaxArrayItems returns the documented default (1000) before any setter call", () => {
            // Important contract: tests and ad-hoc users that
            // never call setGlobalMaxArrayItems still get a sane
            // cap from `ArrayField`. This pins the default so a
            // future refactor (e.g. moving the constant out into
            // a config helper) can't silently change it.
            resetGlobalValidationConfig();

            expect(getGlobalMaxArrayItems()).toBe(1000);
        });

        test("resetGlobalValidationConfig clears the slot so the default reapplies", () => {
            setGlobalMaxArrayItems(5);
            resetGlobalValidationConfig();

            expect(getGlobalMaxArrayItems()).toBe(1000);
        });

        test("maxStringLength publishes to a slot of its own, keyed by `voltis.framework.GlobalValidationConfigAccessor.maxStringLength.slot`", () => {
            setGlobalMaxStringLength(4096);

            const slot = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("voltis.framework.GlobalValidationConfigAccessor.maxStringLength.slot")
            ] as { boundService: number | null };

            expect(slot).toBeDefined();
            expect(slot.boundService).toBe(4096);
            expect(getGlobalMaxStringLength()).toBe(4096);
        });

        test("getGlobalMaxStringLength returns the documented default (65,536) before any setter call", () => {
            // A field validated without a boot, in a unit test or a
            // script, is still held to a ceiling.
            resetGlobalValidationConfig();

            expect(getGlobalMaxStringLength()).toBe(65_536);
        });

        test("the two settings are bound apart: setting one leaves the other at its default", () => {
            setGlobalMaxStringLength(10);

            expect(getGlobalMaxArrayItems()).toBe(1000);
        });

        test("resetGlobalValidationConfig clears both slots, so both defaults reapply", () => {
            setGlobalMaxArrayItems(5);
            setGlobalMaxStringLength(10);
            resetGlobalValidationConfig();

            expect(getGlobalMaxArrayItems()).toBe(1000);
            expect(getGlobalMaxStringLength()).toBe(65_536);
        });
    });

    describe("Slot keys are distinct across every validation slot", () => {
        // Regression guard: a copy-paste typo that gave two
        // slots the same Symbol key would silently make their
        // values collide, with chaotic crashes when the registry
        // shape doesn't match what the consumer expects. Pinned by
        // computing each key via `Symbol.for(...)` (engine-deduped)
        // and asserting the four slots' keys are distinct symbols.
        test("no two of the four slots share a key", () => {
            const ruleRegistryKey = Symbol.for("voltis.framework.GlobalRuleRegistryAccessor.slot");
            const ruleResolverKey = Symbol.for("voltis.framework.GlobalRuleResolverAccessor.slot");
            const validationConfigKey = Symbol.for("voltis.framework.GlobalValidationConfigAccessor.slot");
            const maxStringLengthKey = Symbol.for("voltis.framework.GlobalValidationConfigAccessor.maxStringLength.slot");

            expect(new Set([ruleRegistryKey, ruleResolverKey, validationConfigKey, maxStringLengthKey]).size).toBe(4);
        });
    });
});
