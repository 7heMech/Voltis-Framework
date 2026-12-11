import { describe, expect, test } from "bun:test";

import { OldInputReader } from "#voltis/modules/View/Forms/OldInputReader";

/**
 * `old(field)` puts back what a field held after a form failed
 * validation. It reads the flashed input by a dotted path, and gives
 * text for a string, a number or a boolean and an empty string for
 * anything else. It reads only the input's own keys and plain objects
 * and arrays, so a path can never reach a prototype or a class instance.
 */
const INPUT: Readonly<Record<string, unknown>> = {
    title: "Tea",
    count: 3,
    accepted: true,
    empty: null,
    address: { city: "Leeds", lines: ["1 Road", "Flat 2"] },
    tags: ["a", "b"],
    groups: [{ name: "first" }],
    notFinite: Number.NaN,
};

describe("OldInputReader", () =>
{
    test.each([
        ["a string", "title", "Tea"],
        ["a number", "count", "3"],
        ["a boolean", "accepted", "true"],
        ["a nested field", "address.city", "Leeds"],
        ["an array index", "tags.1", "b"],
        ["an array inside a group", "address.lines.0", "1 Road"],
        ["a group inside an array", "groups.0.name", "first"],
    ])("%s is given as text", (_label, field, text) =>
    {
        expect(OldInputReader.textAt(INPUT, field)).toBe(text);
    });

    test.each([
        ["null", "empty"],
        ["a group", "address"],
        ["a list", "tags"],
        ["a missing field", "nope"],
        ["a path past a scalar", "title.length"],
        ["an empty field", ""],
        ["an empty segment", "address..city"],
        ["an index written 01", "tags.01"],
        ["an index written -1", "tags.-1"],
        ["an index written 1e0", "tags.1e0"],
        ["an index past the end", "tags.5"],
        ["an array's length", "tags.length"],
        ["constructor", "constructor"],
        ["toString", "toString"],
        ["__proto__", "__proto__"],
        ["a prototype reached through a nested object", "address.constructor.name"],
        ["a number that is not finite", "notFinite"],
    ])("%s gives an empty string", (_label, field) =>
    {
        expect(OldInputReader.textAt(INPUT, field)).toBe("");
    });

    test("a class instance in the input is never walked into, even when it has the key asked for", () =>
    {
        class Secretive
        {
            public readonly secret: string = "hidden";
        }

        expect(OldInputReader.textAt({ thing: new Secretive() }, "thing.secret")).toBe("");
    });

    test("a key other code added to Object.prototype is never read, by name or by array index, because only own keys are walked", () =>
    {
        // What a prototype pollution elsewhere in the process leaves
        // behind: every plain object and array inherits these keys.
        const sharedPrototype = Object.prototype as Record<string, unknown>;

        sharedPrototype["voltisInheritedKey"] = "inherited";
        sharedPrototype["5"] = "inherited";

        try
        {
            expect(OldInputReader.textAt(INPUT, "voltisInheritedKey")).toBe("");
            expect(OldInputReader.textAt(INPUT, "address.voltisInheritedKey")).toBe("");
            expect(OldInputReader.textAt(INPUT, "tags.5")).toBe("");
        }
        finally
        {
            Reflect.deleteProperty(sharedPrototype, "voltisInheritedKey");
            Reflect.deleteProperty(sharedPrototype, "5");
        }
    });

    test("an object with no prototype is walked as a plain object", () =>
    {
        const bare = Object.assign(Object.create(null) as Record<string, unknown>, { name: "bare" });

        expect(OldInputReader.textAt({ group: bare }, "group.name")).toBe("bare");
    });

    test("a path of fifty thousand segments gives an empty string and does not throw", () =>
    {
        expect(OldInputReader.textAt(INPUT, Array.from({ length: 50_000 }, () => "a").join("."))).toBe("");
    });

    test("a field that is not text gives an empty string", () =>
    {
        expect(OldInputReader.textAt(INPUT, 5 as unknown as string)).toBe("");
    });
});
