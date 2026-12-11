import { describe, expect, test } from "bun:test";

import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";
import type { RuleResult, ValidationRule } from "#voltis/modules/Validation/Contracts/ValidationRule";
import { RuleLifetimeMismatchError } from "#voltis/modules/Validation/Registry/Errors/RuleLifetimeMismatchError";
import { RuleRegistry } from "#voltis/modules/Validation/Registry/RuleRegistry";

class FakeRule implements ValidationRule<unknown>
{
    public readonly name: string = "fake";

    public validate(_value: unknown, _context: ValidationContext): RuleResult
    {
        return true;
    }
}

class AlternateFakeRule implements ValidationRule<unknown>
{
    public readonly name: string = "alternate-fake";

    public validate(_value: unknown, _context: ValidationContext): RuleResult
    {
        return true;
    }
}

/**
 * The lifetime refusal `act` throws — failing the test when it throws
 * nothing, or something else.
 */
function captureLifetimeRefusal(act: () => unknown): RuleLifetimeMismatchError
{
    try
    {
        act();
    }
    catch (thrown)
    {
        if (thrown instanceof RuleLifetimeMismatchError)
        {
            return thrown;
        }

        throw new Error(`Expected a RuleLifetimeMismatchError, but it threw: ${String(thrown)}`);
    }

    throw new Error("Expected a RuleLifetimeMismatchError, but nothing was thrown.");
}

describe("RuleRegistry", () => {
    describe("`register()` happy paths", () => {
        test("registering a fresh name stores the class and exposes it via `has()` and `classFor()`", () => {
            const registry = new RuleRegistry(createTestServiceContainer());

            registry.register("fake", FakeRule);

            expect(registry.has("fake")).toBe(true);
            expect(registry.classFor("fake")).toBe(FakeRule);
        });

        test("two different names map to two different classes independently", () => {
            const registry = new RuleRegistry(createTestServiceContainer());

            registry.register("fake", FakeRule);
            registry.register("alternate", AlternateFakeRule);

            expect(registry.classFor("fake")).toBe(FakeRule);
            expect(registry.classFor("alternate")).toBe(AlternateFakeRule);
        });
    });

    describe("`register()` duplicate-name guard", () => {
        test("re-registering an existing name throws with a clear, actionable message", () => {
            // Regression: `register()` previously called `Map.set()`
            // unconditionally, which silently replaced an existing entry.
            // Two service providers binding the same name — or a userland
            // rule colliding with a future built-in — would discard the
            // first registration and only the wrong-rule symptom would
            // surface later at validation time, far from the actual cause.
            // The fix fails loud at boot (when registration happens) so
            // the user can correct the misconfiguration immediately.
            const registry = new RuleRegistry(createTestServiceContainer());

            registry.register("fake", FakeRule);

            expect(() => registry.register("fake", AlternateFakeRule)).toThrow(
                /already registered under the name 'fake'/
            );
            expect(() => registry.register("fake", AlternateFakeRule)).toThrow(
                /Duplicate rule names are not allowed/
            );
        });

        test("the original registration is preserved when a duplicate registration is rejected", () => {
            // The duplicate guard must not partially mutate state — if the
            // throw happens, the existing entry stays exactly as it was.
            const registry = new RuleRegistry(createTestServiceContainer());

            registry.register("fake", FakeRule);

            try
            {
                registry.register("fake", AlternateFakeRule);
            }
            catch
            {
                // expected — duplicate
            }

            expect(registry.classFor("fake")).toBe(FakeRule);
        });

        test("registering the SAME class under the same name still throws — duplicates are by name, not by identity", () => {
            // A second `register('email', EmailRule)` from a sloppy
            // service-provider boot is still a misconfiguration worth
            // surfacing, even when the class identity matches. The
            // registry's contract is "one class per name, set once".
            const registry = new RuleRegistry(createTestServiceContainer());

            registry.register("fake", FakeRule);

            expect(() => registry.register("fake", FakeRule)).toThrow(/already registered/);
        });
    });

    describe("`classFor()` lookup", () => {
        test("looking up an unregistered name throws a clear diagnostic", () => {
            const registry = new RuleRegistry(createTestServiceContainer());

            expect(() => registry.classFor("never-registered")).toThrow(
                /No validation rule registered under the name 'never-registered'/
            );
        });
    });

    describe("`has()` lookup", () => {
        test("returns false for an unregistered name and true after registration", () => {
            const registry = new RuleRegistry(createTestServiceContainer());

            expect(registry.has("fake")).toBe(false);

            registry.register("fake", FakeRule);

            expect(registry.has("fake")).toBe(true);
        });
    });

    describe("rule classes are built per use — a shared registration is refused", () => {
        // configure(parameters) writes each use's parameters onto the rule
        // instance, so an instance shared between uses would run one use's
        // check with another's parameters.

        test("a rule class registered as a singleton is refused at register(), naming the rule, its class and the fix", () => {
            const container = createTestServiceContainer();
            container.singleton(FakeRule, FakeRule);
            const registry = new RuleRegistry(container);

            const refusal = captureLifetimeRefusal(() => registry.register("fake", FakeRule));

            expect(refusal.name).toBe("RuleLifetimeMismatchError");
            expect(RuleLifetimeMismatchError.displayName).toBe("RuleLifetimeMismatchError");
            expect(refusal.ruleName).toBe("fake");
            expect(refusal.ruleClassLabel).toBe("FakeRule");
            expect(refusal.registeredLifetime).toBe(Lifetime.SINGLETON);
            expect(refusal.message).toContain("a request could run its check with another request's parameters");
            expect(refusal.message).toContain("Leave FakeRule unregistered or register it transient");
            expect(registry.has("fake")).toBe(false);
        });

        test("a rule class registered request-scoped is refused at register() the same way", () => {
            const container = createTestServiceContainer();
            container.requestScoped(FakeRule, FakeRule);
            const registry = new RuleRegistry(container);

            const refusal = captureLifetimeRefusal(() => registry.register("fake", FakeRule));

            expect(refusal.registeredLifetime).toBe(Lifetime.REQUEST_SCOPED);
            expect(refusal.message).toContain("one instance would serve every use in a request");
        });

        test("factory registrations count too — the lifetime is the registration's, however it builds", () => {
            const container = createTestServiceContainer();
            container.bindFactoryRequestScoped(FakeRule, () => new FakeRule());
            const registry = new RuleRegistry(container);

            expect(captureLifetimeRefusal(() => registry.register("fake", FakeRule)).registeredLifetime)
                .toBe(Lifetime.REQUEST_SCOPED);
        });

        test("an unregistered rule class, or one registered transient, is accepted", () => {
            const container = createTestServiceContainer();
            container.bind(AlternateFakeRule, AlternateFakeRule);
            const registry = new RuleRegistry(container);

            registry.register("fake", FakeRule);
            registry.register("alternate", AlternateFakeRule);

            expect(registry.classFor("fake")).toBe(FakeRule);
            expect(registry.classFor("alternate")).toBe(AlternateFakeRule);
        });

        test("a shared registration made after the rule was registered is refused at classFor(), the lookup every resolution makes", () => {
            // A later boot() hook binding the class would slip past
            // register(); the lookup catches it before any instance is built.
            const container = createTestServiceContainer();
            const registry = new RuleRegistry(container);
            registry.register("fake", FakeRule);
            container.singleton(FakeRule, FakeRule);

            expect(captureLifetimeRefusal(() => registry.classFor("fake")).ruleName).toBe("fake");
        });
    });
});
