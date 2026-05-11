import { describe, expect, test } from "bun:test";

import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";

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

describe("RuleRegistry", () => {
    describe("`register()` happy paths", () => {
        test("registering a fresh name stores the class and exposes it via `has()` and `classFor()`", () => {
            const registry = new RuleRegistry();

            registry.register("fake", FakeRule);

            expect(registry.has("fake")).toBe(true);
            expect(registry.classFor("fake")).toBe(FakeRule);
        });

        test("two different names map to two different classes independently", () => {
            const registry = new RuleRegistry();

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
            const registry = new RuleRegistry();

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
            const registry = new RuleRegistry();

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
            const registry = new RuleRegistry();

            registry.register("fake", FakeRule);

            expect(() => registry.register("fake", FakeRule)).toThrow(/already registered/);
        });
    });

    describe("`classFor()` lookup", () => {
        test("looking up an unregistered name throws a clear diagnostic", () => {
            const registry = new RuleRegistry();

            expect(() => registry.classFor("never-registered")).toThrow(
                /No validation rule registered under the name 'never-registered'/
            );
        });
    });

    describe("`has()` lookup", () => {
        test("returns false for an unregistered name and true after registration", () => {
            const registry = new RuleRegistry();

            expect(registry.has("fake")).toBe(false);

            registry.register("fake", FakeRule);

            expect(registry.has("fake")).toBe(true);
        });
    });
});
