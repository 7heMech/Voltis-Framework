import { describe, expect, test } from "bun:test";

import { StringLeafWalker } from "#voltis/modules/Utilities/StringLeafWalker/StringLeafWalker";

/**
 * `StringLeafWalker.walk(value, transformLeaf)` is the module-agnostic traversal primitive
 * that applies a per-leaf function to every string within a nested plain-object / array
 * structure. It recurses only into plain objects and arrays, applies `transformLeaf` to
 * every string leaf, mutates the structure in place, and returns its root. The built-in
 * HTTP input transforms (`TrimStrings`, `ConvertEmptyStringsToNull`) are its canonical
 * consumer. It is also a prototype-pollution boundary for parsed input: `JSON.parse` can
 * surface `__proto__` / `constructor` / `prototype` as own data keys, and the walker must
 * write those back without ever reaching `Object.prototype`'s setter.
 *
 * These tests pin four things precisely: WHAT gets walked (plain objects/arrays and
 * null-prototype records — never a File/Date/class instance), the in-place mutation
 * contract (same reference for containers, new value for primitive roots), the security
 * contract (no pollution, while the dangerous keys' own VALUES are still transformed), and
 * the key and the path each leaf is handed, which is how `TrimStrings` leaves a password
 * field, and everything nested under one, as typed.
 */

// A leaf marker that makes "was this string visited?" observable in assertions. Any
// untouched string passes through unchanged; any visited string gains the suffix.
const VISIT_MARKER: string = "::seen";

function markVisited(leaf: string): string
{
    return `${leaf}${VISIT_MARKER}`;
}

// A class instance whose prototype is neither `Object.prototype` nor `null`, used to prove
// non-plain objects are returned untouched and never recursed into.
class CustomShape
{
    public label: string = "untouched";
    public nested: { inner: string } = { inner: "alsoUntouched" };
}

describe("StringLeafWalker.walk", () => {
    describe("primitive leaves", () => {
        test("a bare string root is replaced by the transform's return value (not mutated in place)", () => {
            const result = StringLeafWalker.walk("hello", markVisited);

            expect(result).toBe(`hello${VISIT_MARKER}`);
        });

        test("a string leaf may be transformed to a non-string value — the walker returns whatever the leaf function yields", () => {
            // `ConvertEmptyStringsToNull` relies on this: a string leaf can become `null`.
            const result = StringLeafWalker.walk("anything", () => null);

            expect(result).toBeNull();
        });

        test.each([
            ["number", 42],
            ["zero", 0],
            ["negative-zero", -0],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["boolean true", true],
            ["boolean false", false],
            ["null", null],
            ["undefined", undefined],
            ["bigint", 10n],
        ])("a %s root is returned unchanged — only strings are passed to the leaf transform", (_label, primitive) => {
            // The leaf transform would throw if handed a non-string (`.trim()` etc.), so
            // "returned unchanged" also proves the transform was never invoked.
            const result = StringLeafWalker.walk(primitive, markVisited);

            expect(result).toBe(primitive);
        });
    });

    describe("deep traversal of plain objects and arrays", () => {
        test("every string property of a flat object is transformed; non-string siblings are left alone", () => {
            const input = { name: "ada", age: 36, active: true, note: "hi" };

            const result = StringLeafWalker.walk(input, markVisited) as typeof input;

            expect(result).toEqual({
                name:   `ada${VISIT_MARKER}`,
                age:    36,
                active: true,
                note:   `hi${VISIT_MARKER}`,
            });
        });

        test("every string element of a flat array is transformed in element order", () => {
            const input = ["", "a", "b"];

            const result = StringLeafWalker.walk(input, markVisited) as string[];

            expect(result).toEqual([`${VISIT_MARKER}`, `a${VISIT_MARKER}`, `b${VISIT_MARKER}`]);
        });

        test("a mixed array preserves non-string elements at their positions and transforms only the strings", () => {
            const input = ["a", 1, "b", null, true];

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).toEqual([`a${VISIT_MARKER}`, 1, `b${VISIT_MARKER}`, null, true]);
        });

        test("strings nested through arbitrarily mixed objects and arrays are all reached", () => {
            const input = {
                user: {
                    name: "grace",
                    tags: ["admin", "owner"],
                    meta: { bio: "engineer", since: 1985 },
                },
                items: [
                    { title: "first", qty: 2 },
                    { title: "second", qty: 0 },
                ],
            };

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).toEqual({
                user: {
                    name: `grace${VISIT_MARKER}`,
                    tags: [`admin${VISIT_MARKER}`, `owner${VISIT_MARKER}`],
                    meta: { bio: `engineer${VISIT_MARKER}`, since: 1985 },
                },
                items: [
                    { title: `first${VISIT_MARKER}`, qty: 2 },
                    { title: `second${VISIT_MARKER}`, qty: 0 },
                ],
            });
        });

        test("an array of arrays of strings is transformed at every depth", () => {
            const input = [["a", "b"], ["c", ["d"]]];

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).toEqual([
                [`a${VISIT_MARKER}`, `b${VISIT_MARKER}`],
                [`c${VISIT_MARKER}`, [`d${VISIT_MARKER}`]],
            ]);
        });

        test("a deeply nested chain (~50 levels) is fully traversed without overflowing the stack", () => {
            // Guards against the recursion either bailing out early or blowing the stack on
            // realistic-but-deep parsed input.
            const depth: number = 50;

            let leaf: Record<string, unknown> = { value: "bottom" };
            for (let level = 0; level < depth; level++)
            {
                leaf = { child: leaf };
            }

            const result = StringLeafWalker.walk(leaf, markVisited);

            let cursor: Record<string, unknown> = result as Record<string, unknown>;
            for (let level = 0; level < depth; level++)
            {
                cursor = cursor.child as Record<string, unknown>;
            }

            expect(cursor.value).toBe(`bottom${VISIT_MARKER}`);
        });
    });

    describe("in-place mutation contract", () => {
        test("an object root is mutated in place — the returned reference is the exact same object", () => {
            const input = { name: "leaf" };

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).toBe(input);
            expect(input.name).toBe(`leaf${VISIT_MARKER}`);
        });

        test("an array root is mutated in place — the returned reference is the exact same array", () => {
            const input = ["x"];

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).toBe(input);
            expect(input[0]).toBe(`x${VISIT_MARKER}`);
        });

        test("nested container references are preserved — children are mutated, not rebuilt", () => {
            // The same data must be visible through every accessor that shares the
            // structure, so the walker must mutate child containers rather than clone them.
            const child = { name: "child" };
            const input = { child };

            StringLeafWalker.walk(input, markVisited);

            expect(input.child).toBe(child);
            expect(child.name).toBe(`child${VISIT_MARKER}`);
        });

        test("a string root is NOT mutated in place (strings are immutable) — the new value is returned instead", () => {
            const input = "value";

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).not.toBe(input);
            expect(result).toBe(`value${VISIT_MARKER}`);
        });
    });

    describe("non-plain objects pass through untouched (a multipart File is never walked)", () => {
        test("a File instance is returned by identity and its string-bearing fields are left intact", () => {
            // The File-safety case: a `File` part must never be recursed into.
            const file = new File(["body bytes"], "  report.txt  ", { type: "text/plain" });

            const result = StringLeafWalker.walk(file, markVisited);

            expect(result).toBe(file);
            expect(file.name).toBe("  report.txt  ");
            expect(Object.getPrototypeOf(file)).not.toBe(Object.prototype);
            expect(Object.getPrototypeOf(file)).not.toBeNull();
        });

        test("a Date instance is returned by identity and is not treated as a record of its internals", () => {
            const date = new Date("2026-06-27T00:00:00.000Z");
            const originalTime: number = date.getTime();

            const result = StringLeafWalker.walk(date, markVisited);

            expect(result).toBe(date);
            expect(date.getTime()).toBe(originalTime);
        });

        test("a class instance is returned by identity and its string properties — including nested ones — are unchanged", () => {
            const instance = new CustomShape();

            const result = StringLeafWalker.walk(instance, markVisited);

            expect(result).toBe(instance);
            expect(instance.label).toBe("untouched");
            expect(instance.nested.inner).toBe("alsoUntouched");
            expect(Object.getPrototypeOf(instance)).toBe(CustomShape.prototype);
        });

        test("a non-plain object nested as a property value is left intact while its plain-object siblings are walked", () => {
            const file = new File(["bytes"], "  keep.png  ", { type: "image/png" });
            const input = { upload: file, caption: "  a caption  " };

            StringLeafWalker.walk(input, markVisited);

            expect(input.upload).toBe(file);
            expect(input.upload.name).toBe("  keep.png  ");
            expect(input.caption).toBe(`  a caption  ${VISIT_MARKER}`);
        });
    });

    describe("null-prototype objects ARE walked", () => {
        test("an Object.create(null) record with string properties is recursed into and transformed", () => {
            // The framework's body view uses a null-prototype record; it must be walked.
            const record: Record<string, unknown> = Object.create(null);
            record.name = "value";
            record.count = 3;

            const result = StringLeafWalker.walk(record, markVisited) as Record<string, unknown>;

            expect(result).toBe(record);
            expect(record.name).toBe(`value${VISIT_MARKER}`);
            expect(record.count).toBe(3);
            expect(Object.getPrototypeOf(record)).toBeNull();
        });

        test("the JSON-parse object shape (Object.prototype-backed) is walked the same as a literal", () => {
            const parsed = JSON.parse('{"name":"value","nested":{"inner":"deep"}}');

            const result = StringLeafWalker.walk(parsed, markVisited);

            expect(result).toEqual({
                name:   `value${VISIT_MARKER}`,
                nested: { inner: `deep${VISIT_MARKER}` },
            });
        });
    });

    describe("prototype-pollution safety", () => {
        test("own forbidden keys arriving via JSON.parse are transformed by value without polluting Object.prototype", () => {
            // `JSON.parse` surfaces `__proto__` / `constructor` / `prototype` as OWN
            // enumerable data keys while keeping `Object.prototype` as the prototype, so
            // the walker visits them. A naive `record[key] = ...` write of `__proto__`
            // would hit the prototype setter; the walker uses `Object.defineProperty`.
            const malicious = JSON.parse(
                '{"__proto__":"protoVal","constructor":"ctorVal","prototype":"protoKeyVal","safe":"safeVal"}',
            );

            const result = StringLeafWalker.walk(malicious, markVisited);

            // (a) No pollution: nothing leaked onto Object.prototype, and the object's real
            // prototype is unchanged.
            expect(({} as Record<string, unknown>).safe).toBeUndefined();
            expect((Object.prototype as Record<string, unknown>).protoVal).toBeUndefined();
            expect((Object.prototype as Record<string, unknown>).safeVal).toBeUndefined();
            expect(Object.getPrototypeOf(result)).toBe(Object.prototype);

            // (b) The own forbidden-key VALUES were still transformed (the defineProperty
            // write path), read via descriptors so we observe the own value, not the
            // prototype.
            expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.value).toBe(`protoVal${VISIT_MARKER}`);
            expect(Object.getOwnPropertyDescriptor(result, "constructor")?.value).toBe(`ctorVal${VISIT_MARKER}`);
            expect(Object.getOwnPropertyDescriptor(result, "prototype")?.value).toBe(`protoKeyVal${VISIT_MARKER}`);
            expect((result as Record<string, unknown>).safe).toBe(`safeVal${VISIT_MARKER}`);
        });

        test("an own __proto__ key installed via Object.defineProperty is transformed without rewriting the prototype", () => {
            // The non-JSON route to an own dangerous key: explicit defineProperty. The
            // walker must re-define (not assign) it, leaving the prototype untouched.
            const target: Record<string, unknown> = {};
            Object.defineProperty(target, "__proto__", {
                value:        "dangerVal",
                writable:     true,
                enumerable:   true,
                configurable: true,
            });

            const result = StringLeafWalker.walk(target, markVisited);

            expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
            expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.value).toBe(`dangerVal${VISIT_MARKER}`);
            expect((Object.prototype as Record<string, unknown>).dangerVal).toBeUndefined();
        });

        test("a nested structure held under an own __proto__ key is recursed into and its leaves transformed", () => {
            // Proves the forbidden-key branch still recurses: the value under `__proto__`
            // is an object whose own string leaf must be visited.
            const malicious = JSON.parse('{"__proto__":{"deep":"nestedVal"}}');

            const result = StringLeafWalker.walk(malicious, markVisited);

            const heldUnderProto = Object.getOwnPropertyDescriptor(result, "__proto__")?.value as { deep: string };
            expect(heldUnderProto.deep).toBe(`nestedVal${VISIT_MARKER}`);
            expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
        });

        test("a forbidden key surviving the walk stays enumerable, writable and configurable — definition does not silently lock it", () => {
            // The defineProperty write must reproduce a normal data property, not a frozen
            // or hidden one, so downstream code sees an ordinary field.
            const malicious = JSON.parse('{"__proto__":"x"}');

            const result = StringLeafWalker.walk(malicious, markVisited);

            const descriptor = Object.getOwnPropertyDescriptor(result, "__proto__");
            expect(descriptor?.enumerable).toBe(true);
            expect(descriptor?.writable).toBe(true);
            expect(descriptor?.configurable).toBe(true);
        });
    });

    describe("empty and value-free containers", () => {
        test("an empty object is returned by identity and stays empty", () => {
            const input: Record<string, unknown> = {};

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).toBe(input);
            expect(Object.keys(input)).toHaveLength(0);
        });

        test("an empty array is returned by identity and stays empty", () => {
            const input: unknown[] = [];

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).toBe(input);
            expect(input).toHaveLength(0);
        });

        test("an object with only non-string values is returned unchanged in content", () => {
            const input = { count: 1, active: false, missing: null, nested: { n: 2 } };

            const result = StringLeafWalker.walk(input, markVisited);

            expect(result).toEqual({ count: 1, active: false, missing: null, nested: { n: 2 } });
        });
    });
});

describe("StringLeafWalker.walk — the key each leaf is handed", () => {
    /** Walks `value`, recording each leaf with the key it was handed, and leaves every leaf as it was. */
    function keysHandedOver(value: unknown): readonly (readonly [string, string | null])[]
    {
        const handedOver: (readonly [string, string | null])[] = [];

        StringLeafWalker.walk(value, (leaf, key) => {
            handedOver.push([leaf, key]);

            return leaf;
        });

        return handedOver;
    }

    test("a property's string is handed the property's own name, at every depth of plain objects", () => {
        expect(keysHandedOver({ a: "1", nested: { b: "2", deeper: { c: "3" } } })).toEqual([["1", "a"], ["2", "b"], ["3", "c"]]);
    });

    test("every element of a list, at any depth of lists, is handed the name of the property that holds the outer list", () => {
        expect(keysHandedOver({ list: ["2", ["3", ["4"]]] })).toEqual([["2", "list"], ["3", "list"], ["4", "list"]]);
    });

    test("an object inside a list hands its strings their own property names, not the list's", () => {
        expect(keysHandedOver({ users: [{ name: "Ada", roles: ["admin"] }] })).toEqual([["Ada", "name"], ["admin", "roles"]]);
    });

    test("a string that is the root, or sits in a list no property holds, is handed null", () => {
        expect(keysHandedOver("root")).toEqual([["root", null]]);
        expect(keysHandedOver(["in a bare list", ["deeper"]])).toEqual([["in a bare list", null], ["deeper", null]]);
    });

    test("a property whose name reads as a number is handed its name as text", () => {
        expect(keysHandedOver({ 0: "first", "10": "tenth" })).toEqual([["first", "0"], ["tenth", "10"]]);
    });

    test("a null-prototype record hands each string its property's name", () => {
        const record: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

        record["password"] = "secret";

        expect(keysHandedOver(record)).toEqual([["secret", "password"]]);
    });

    test("the keys JSON can surface as own data keys are handed their names like any other, and nothing reaches the prototype", () => {
        const parsed: unknown = JSON.parse("{\"__proto__\": {\"password\": \"secret\"}, \"constructor\": \"c\", \"prototype\": [\"p\"]}");
        const stringUnderProto: unknown = JSON.parse("{\"__proto__\": \"direct\"}");

        expect(keysHandedOver(parsed)).toEqual([["secret", "password"], ["c", "constructor"], ["p", "prototype"]]);
        expect(keysHandedOver(stringUnderProto)).toEqual([["direct", "__proto__"]]);
        expect(({} as Record<string, unknown>)["password"]).toBeUndefined();
    });
});

describe("StringLeafWalker.walk — the path each leaf is handed", () => {
    /** Walks `value`, recording each leaf with the path it was handed, and leaves every leaf as it was. */
    function pathsHandedOver(value: unknown): readonly (readonly [string, readonly string[]])[]
    {
        const handedOver: (readonly [string, readonly string[]])[] = [];

        StringLeafWalker.walk(value, (leaf, _key, path) => {
            handedOver.push([leaf, [...path]]);

            return leaf;
        });

        return handedOver;
    }

    test("a string is handed the names of the properties from the root down to it, the last of which is its key", () => {
        expect(pathsHandedOver({ password: { current: "a", new: "b" }, name: "c" })).toEqual([
            ["a", ["password", "current"]],
            ["b", ["password", "new"]],
            ["c", ["name"]],
        ]);
    });

    test("a list's positions are not names: an element is handed the path of the property that holds the list", () => {
        expect(pathsHandedOver({ user: { roles: ["admin", ["nested"]], tags: [{ label: "x" }] } })).toEqual([
            ["admin", ["user", "roles"]],
            ["nested", ["user", "roles"]],
            ["x", ["user", "tags", "label"]],
        ]);
    });

    test("a string that is the root, or sits in a list no property holds, is handed an empty path", () => {
        expect(pathsHandedOver("root")).toEqual([["root", []]]);
        expect(pathsHandedOver(["bare", [{ deep: "d" }]])).toEqual([["bare", []], ["d", ["deep"]]]);
    });

    // Regression: a path copied at every level cost time and memory that grew with the
    // depth times the number of strings, which let one nested request body hold the
    // server for seconds. The walk now shares one path, valid during the call.
    test("every leaf is handed the walker's one path, which is valid during the call: a copy keeps it, the array itself moves on", () => {
        const handedPaths: (readonly string[])[] = [];
        const copiedPaths: (readonly string[])[] = [];

        StringLeafWalker.walk({ a: { b: "1" }, c: "2" }, (leaf, _key, path) => {
            handedPaths.push(path);
            copiedPaths.push([...path]);

            return leaf;
        });

        expect(copiedPaths).toEqual([["a", "b"], ["c"]]);
        expect(handedPaths[0]).toBe(handedPaths[1]);
        expect(handedPaths[0]).toEqual([]);
    });

    test("the path is the same length when a leaf is reached however many siblings came before it", () => {
        const pathLengths: number[] = [];
        const siblings = Object.fromEntries(Array.from({ length: 50 }, (_unused, index) => [`field${index}`, { inner: "x" }]));

        StringLeafWalker.walk(siblings, (leaf, _key, path) => {
            pathLengths.push(path.length);

            return leaf;
        });

        expect(pathLengths).toEqual(Array.from({ length: 50 }, () => 2));
    });
});

describe("StringLeafWalker.walk — properties a walk is told to skip", () => {
    test("a property skipProperty answers true for is left as it is, with everything nested under it", () => {
        const input = { name: " a ", password: { current: " b ", history: [" c "] }, user: { password_hint: " d " } };

        StringLeafWalker.walk(input, (leaf) => leaf.trim(), { skipProperty: (propertyName) => propertyName.includes("password") });

        expect(input).toEqual({ name: "a", password: { current: " b ", history: [" c "] }, user: { password_hint: " d " } });
    });

    // Regression: deciding whether to skip by reading the whole path at every
    // string made the cost the depth times the number of strings.
    test("each property is asked about once, however many strings sit under it", () => {
        const askedAbout: string[] = [];
        const input = { list: Array.from({ length: 1_000 }, () => "x"), nested: { inner: ["y", "z"] } };

        StringLeafWalker.walk(input, (leaf) => leaf, {
            skipProperty: (propertyName) => {
                askedAbout.push(propertyName);

                return false;
            },
        });

        expect(askedAbout).toEqual(["list", "nested", "inner"]);
    });

    test("an array's elements are never asked about, since a position is not a name", () => {
        const askedAbout: string[] = [];

        StringLeafWalker.walk(["a", ["b"]], (leaf) => leaf, {
            skipProperty: (propertyName) => {
                askedAbout.push(propertyName);

                return true;
            },
        });

        expect(askedAbout).toEqual([]);
    });
});

describe("StringLeafWalker.walk — any depth, and each container once", () => {
    test("a structure nested 100,000 deep is walked without overflowing the call stack", () => {
        const input = JSON.parse(`${"[".repeat(100_000)}" deep "${"]".repeat(100_000)}`) as unknown;

        StringLeafWalker.walk(input, (leaf) => leaf.trim());

        let innermost: unknown = input;

        while (Array.isArray(innermost))
        {
            innermost = innermost[0];
        }

        expect(innermost).toBe("deep");
    });

    // Regression: the path was copied at every level of an object and every string
    // read the whole of it, so a body 4,000 deep around 200,000 strings took over
    // ten seconds. The walk now costs time that grows with the size alone.
    test("4,000 nested objects around 200,000 strings are walked in well under two seconds", () => {
        const input = JSON.parse(`${'{"a":'.repeat(4_000)}[${Array.from({ length: 200_000 }, () => '" x "').join(",")}]${"}".repeat(4_000)}`) as unknown;
        const started = performance.now();

        StringLeafWalker.walk(input, (leaf) => leaf.trim(), { skipProperty: (propertyName) => propertyName.includes("password") });

        expect(performance.now() - started).toBeLessThan(2_000);
    });

    test("a container reached twice is transformed once", () => {
        const shared = { label: "x" };

        StringLeafWalker.walk({ first: shared, second: shared }, (leaf) => `${leaf}!`);

        expect(shared.label).toBe("x!");
    });

    test("a structure that holds itself is walked once, and the walk ends", () => {
        const looped: Record<string, unknown> = { label: "x" };

        looped["self"] = looped;

        StringLeafWalker.walk(looped, (leaf) => `${leaf}!`);

        expect(looped["label"]).toBe("x!");
    });
});
