import { describe, expect, test } from "bun:test";

import { IsolatedFailure } from "@voltis/modules/Container/Errors/IsolatedFailure";

/**
 * The mark that tells the uncaught-failure guard a failure handed to the
 * runtime had already been contained. A marked failure is logged and the
 * process continues, and an unmarked one ends a served process, so the
 * mark must be found on every wrapper and never on anything else: not on
 * an ordinary error, not on one that merely copies the name, and not by
 * reading a value that throws when it is read.
 */

describe("IsolatedFailure", () =>
{
    test("holds the failure it contained as its cause, its own message, and a name that survives minification", () =>
    {
        const contained = new Error("the listener's own failure");
        const isolated = new IsolatedFailure("A listener threw while a request scope was being disposed.", { cause: contained });

        expect(isolated).toBeInstanceOf(Error);
        expect(isolated.message).toBe("A listener threw while a request scope was being disposed.");
        expect(isolated.cause).toBe(contained);
        expect(isolated.name).toBe("IsolatedFailure");
        expect(IsolatedFailure.displayName).toBe("IsolatedFailure");
    });

    test("is recognised by its mark", () =>
    {
        expect(IsolatedFailure.isIsolatedFailure(new IsolatedFailure("contained", { cause: null }))).toBe(true);
    });

    test("its mark is a registered symbol, so a second copy of the framework, as a bundle may hold, finds it too", () =>
    {
        const isolated = new IsolatedFailure("contained", { cause: null });

        expect(Reflect.get(isolated, Symbol.for("voltis.framework.IsolatedFailure.mark"))).toBe(true);
    });

    test("its mark is not enumerable, so a log that writes an error's own properties never writes it", () =>
    {
        const isolated = new IsolatedFailure("contained", { cause: null });

        expect(Object.getOwnPropertySymbols(isolated).every((symbol) => Object.getOwnPropertyDescriptor(isolated, symbol)?.enumerable === false)).toBe(true);
        // Spreading copies an object's own enumerable properties, symbols included.
        expect(Object.getOwnPropertySymbols({ ...isolated })).toEqual([]);
    });

    test.each([
        ["an ordinary Error", new Error("not contained")],
        ["an Error named IsolatedFailure by hand", Object.assign(new Error("lookalike"), { name: "IsolatedFailure" })],
        ["an object holding the mark's name as a string key", { "voltis.framework.IsolatedFailure.mark": true }],
        ["an object whose mark is not true", { [Symbol.for("voltis.framework.IsolatedFailure.mark")]: "yes" }],
        ["undefined", undefined],
        ["null", null],
        ["a string", "IsolatedFailure"],
        ["a number", 7],
    ])("is not found on %s", (_description, value: unknown) =>
    {
        expect(IsolatedFailure.isIsolatedFailure(value)).toBe(false);
    });

    test("is not found on a revoked proxy, whose every read throws, and the check never throws itself", () =>
    {
        const { proxy, revoke } = Proxy.revocable({}, {});

        revoke();

        expect(() => IsolatedFailure.isIsolatedFailure(proxy)).not.toThrow();
        expect(IsolatedFailure.isIsolatedFailure(proxy)).toBe(false);
    });
});
