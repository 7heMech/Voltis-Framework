import { describe, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

import { JsonCycleLocator } from "@voltis/modules/Http/Json/JsonCycleLocator";
import type { JsonCycle } from "@voltis/modules/Http/Json/Types/JsonCycle";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RedactionSentinels } from "@voltis/modules/Testing/Internal/Assertions/RedactionSentinels";

/**
 * Where a value refers back to itself, as `response.json()` reports it:
 * the property that closes the cycle and the enclosing value it refers
 * to, as JSONPaths of capped, escaped names that never carry a value.
 * The walk takes `JSON.stringify`'s own steps and stops where it
 * stopped — at the cycle, or at a BigInt it refused first — so it
 * reaches the cycle the serialisation refused and, for a value that
 * reads the same each time, does no more work than the serialisation
 * did.
 */

type Node = Record<string, unknown>;

/** An object whose `self` property refers back to it. */
function selfReferring(fields: Node = {}): Node
{
    const node: Node = { ...fields };
    node["self"] = node;
    return node;
}

/** A chain `depth` objects deep, each holding the next as `n`, whose last refers back to the first. */
function cyclicChain(depth: number): Node
{
    const root: Node = {};
    let current = root;

    for (let index = 1; index < depth; index += 1)
    {
        const next: Node = {};
        current["n"] = next;
        current = next;
    }

    current["back"] = root;
    return root;
}

/** The cycle in `value`, failing the test when the locator finds none. */
function cycleIn(value: unknown): JsonCycle
{
    const cycle = JsonCycleLocator.findCycle(value);

    if (cycle === null)
    {
        throw new Error("expected the locator to find a cycle, but it found none");
    }

    return cycle;
}

/** Whether `JSON.stringify` itself refuses the value. */
function stringifyRefuses(value: unknown): boolean
{
    try
    {
        JSON.stringify(value);
        return false;
    }
    catch (serialisationError)
    {
        return serialisationError instanceof TypeError;
    }
}

/**
 * An object whose `toJSON()` wraps the object in a fresh one, so each
 * serialisation step meets a new value: an endless value, cut short
 * after `limit` calls so a walk that follows it still ends. The calls
 * are counted.
 */
function expandingValue(limit: number): { readonly value: Node; readonly calls: () => number }
{
    let toJsonCalls = 0;
    const value: Node = {};

    value["toJSON"] = function(): unknown
    {
        toJsonCalls += 1;
        return toJsonCalls > limit ? "end" : { inner: value };
    };

    return { value, calls: () => toJsonCalls };
}

describe("JsonCycleLocator", () => {
    describe("the path of the property that closes the cycle, and of the value it refers to", () => {
        test("a property referring to the object that holds it", () => {
            expect(cycleIn(selfReferring())).toEqual({ path: "$.self", referencedPath: "$" });
        });

        test("loaded objects that point at each other: a post whose author's posts include it", () => {
            const post: Node = { id: 1, title: "Hello" };
            const author: Node = { name: "Ada", posts: [post] };
            post["author"] = author;

            expect(cycleIn({ posts: [post] })).toEqual({ path: "$.posts[0].author.posts[0]", referencedPath: "$.posts[0]" });
        });

        test("an array index is written [n]", () => {
            const list: unknown[] = ["a", "b"];
            list.push(list);

            expect(cycleIn(list)).toEqual({ path: "$[2]", referencedPath: "$" });
            expect(cycleIn({ rows: [{}, { list }] })).toEqual({ path: "$.rows[1].list[2]", referencedPath: "$.rows[1].list" });
        });

        test("a plain identifier is written .name, and $ and _ count as identifier characters", () => {
            expect(cycleIn({ $meta: { _inner: selfReferring() } }).path).toBe("$.$meta._inner.self");
        });

        test.each([
            ["a space", "has space", "$[\"has space\"]"],
            ["a leading digit", "1st", "$[\"1st\"]"],
            ["a quote and a backslash", "a\"b\\c", "$[\"a\\\"b\\\\c\"]"],
            ["an empty name", "", "$[\"\"]"],
        ])("a name with %s is quoted and escaped as a JSON string", (_, propertyName, expectedPath) => {
            const node: Node = {};
            node[propertyName] = node;

            expect(cycleIn(node).path).toBe(expectedPath);
        });

        test("a name holding control characters, DEL, C1 controls or the Unicode line terminators is written with every one escaped", () => {
            const unsafeName = ["a", "\x07", "b", "\x1B", "c", "\x7F", "d", "\x85", "e", String.fromCharCode(0x2028), "f", String.fromCharCode(0x2029)].join("");
            const node: Node = {};
            node[unsafeName] = node;

            const { path } = cycleIn(node);

            expect(path).toBe("$[\"a\\u0007b\\u001bc\\u007fd\\u0085e\\u2028f\\u2029\"]");
            expect(/[\x00-\x1F\x7F-\x9F]/.test(path)).toBe(false);
            expect(path.includes(String.fromCharCode(0x2028)) || path.includes(String.fromCharCode(0x2029))).toBe(false);
        });

        test("a lone surrogate in a name is escaped, so the path is well-formed", () => {
            const node: Node = {};
            node["a\uD800b"] = node;

            const { path } = cycleIn(node);

            expect(path).toBe("$[\"a\\ud800b\"]");
            expect(path.isWellFormed()).toBe(true);
        });

        test("a name longer than 64 code points is cut at 64 and marked, then quoted, since the mark is no identifier character", () => {
            const node: Node = {};
            node["k".repeat(70)] = node;

            expect(cycleIn(node).path).toBe(`$["${"k".repeat(64)}\u2026"]`);
        });

        test("the cut counts code points, so a name of emoji keeps whole characters, never half a pair", () => {
            const node: Node = {};
            node["\u{1F642}".repeat(70)] = node;

            const { path } = cycleIn(node);

            expect(path).toBe(`$["${"\u{1F642}".repeat(64)}\u2026"]`);
            expect(path.isWellFormed()).toBe(true);
        });

        test("a name of exactly 64 code points is kept whole", () => {
            const node: Node = {};
            node["k".repeat(64)] = node;

            expect(cycleIn(node).path).toBe(`$.${"k".repeat(64)}`);
        });

        test("a path deeper than 24 segments keeps 12 from each end around a mark", () => {
            const { path, referencedPath } = cycleIn(cyclicChain(31));

            expect(path).toBe(`$${".n".repeat(12)}\u2026${".n".repeat(11)}.back`);
            expect(referencedPath).toBe("$");
        });

        test("a path of exactly 24 segments is kept whole, and one of 25 is cut", () => {
            expect(cycleIn(cyclicChain(24)).path).toBe(`$${".n".repeat(23)}.back`);
            expect(cycleIn(cyclicChain(25)).path).toBe(`$${".n".repeat(12)}\u2026${".n".repeat(11)}.back`);
        });

        test("the referenced path is cut the same way when it runs deep", () => {
            const root: Node = {};
            let deepest = root;

            for (let index = 0; index < 30; index += 1)
            {
                const next: Node = {};
                deepest["n"] = next;
                deepest = next;
            }

            deepest["self"] = deepest;

            expect(cycleIn(root)).toEqual({
                path: `$${".n".repeat(12)}\u2026${".n".repeat(11)}.self`,
                referencedPath: `$${".n".repeat(12)}\u2026${".n".repeat(12)}`,
            });
        });

        test("values never appear, though names do: a name on the path is written, capped, and a value is not", () => {
            const sentinels = new RedactionSentinels();
            const plantedValue = sentinels.plant("value");
            const plantedName = sentinels.plant("name");

            const node: Node = { secret: plantedValue, list: [plantedValue] };
            node[plantedName] = node;

            const cycle = cycleIn({ token: plantedValue, holder: node });

            expect(cycle.path).toBe(`$.holder["${plantedName}"]`);
            sentinels.assertAbsentFromText(cycle.path.replace(plantedName, ""), "path");
            sentinels.assertAbsentFromText(cycle.referencedPath, "referencedPath");
        });
    });

    describe("a cycle is a reference back to an enclosing value, not a second reference to one", () => {
        test("one object shared by two branches, or twice in one array, is no cycle, and serialises", () => {
            const shared: Node = { id: 1 };
            const value = { left: shared, right: shared, both: [shared, shared], nested: { again: shared } };

            expect(stringifyRefuses(value)).toBe(false);
            expect(JsonCycleLocator.findCycle(value)).toBeNull();
        });

        test("a value with no cycle at all gives null", () => {
            expect(JsonCycleLocator.findCycle({ a: [1, { b: "c" }], d: null })).toBeNull();
            expect(JsonCycleLocator.findCycle([])).toBeNull();
        });

        test.each([
            ["a string", "text"],
            ["a number", 4],
            ["null", null],
            ["undefined", undefined],
        ])("a root that is %s holds nothing to walk", (_, root) => {
            expect(JsonCycleLocator.findCycle(root)).toBeNull();
        });
    });

    describe("it takes JSON.stringify's steps: toJSON(key), own enumerable keys, unwrapped boxes", () => {
        test("toJSON is called with the key it serialises under: the property name, the index as text, and '' at the root", () => {
            const keysSeen: string[] = [];
            const recordKey = function(key: string): string
            {
                keysSeen.push(key);
                return "written";
            };

            JsonCycleLocator.findCycle({ toJSON: recordKey });
            JsonCycleLocator.findCycle({ named: { toJSON: recordKey }, listed: [{ toJSON: recordKey }] });

            expect(keysSeen).toEqual(["", "named", "0"]);
        });

        test("a cycle through what toJSON returns is found, at the property that returned it", () => {
            const loop = selfReferring();

            expect(cycleIn({ wrap: { toJSON: () => loop } })).toEqual({ path: "$.wrap.self", referencedPath: "$.wrap" });
        });

        test("a toJSON that returns a fresh object breaks the cycle, as it does for the serialisation", () => {
            const node = selfReferring({ toJSON: () => ({ fresh: true }) });

            expect(stringifyRefuses({ node })).toBe(false);
            expect(JsonCycleLocator.findCycle({ node })).toBeNull();
        });

        test("a function's toJSON is called too, so a cycle through one is found", () => {
            const loop = selfReferring();
            const callable = Object.assign(function(): void {}, { toJSON: () => loop });

            expect(stringifyRefuses({ callable })).toBe(true);
            expect(cycleIn({ callable })).toEqual({ path: "$.callable.self", referencedPath: "$.callable" });
        });

        test("a BigInt with a toJSON is written by it, so it is no refusal and the cycle beyond it is found", () => {
            const prototypeWithToJson = BigInt.prototype as { toJSON?: () => string };

            try
            {
                prototypeWithToJson.toJSON = function(): string
                {
                    return "big";
                };

                const value = { big: 7n, node: selfReferring() };

                expect(cycleIn(value)).toEqual({ path: "$.node.self", referencedPath: "$.node" });
            }
            finally
            {
                delete prototypeWithToJson.toJSON;
            }
        });

        test("a function, a symbol and undefined are dropped, so nothing reached only through them is a cycle", () => {
            const root: Node = {};
            root["callable"] = Object.assign(function(): void {}, { back: root });
            root["marker"] = Symbol("marker");
            root["missing"] = undefined;

            expect(stringifyRefuses(root)).toBe(false);
            expect(JsonCycleLocator.findCycle(root)).toBeNull();
        });

        test("a symbol-keyed or non-enumerable property is never walked", () => {
            const root: Node = {};
            Object.defineProperty(root, Symbol("hidden"), { value: root, enumerable: true });
            Object.defineProperty(root, "hidden", { value: root, enumerable: false });

            expect(stringifyRefuses(root)).toBe(false);
            expect(JsonCycleLocator.findCycle(root)).toBeNull();
        });

        test("a boxed number, string or boolean is written as its primitive, so properties hung on one are never walked", () => {
            const root: Node = {};
            root["count"] = Object.assign(new Number(1), { back: root });
            root["label"] = Object.assign(new String("ab"), { back: root });
            root["flag"] = Object.assign(new Boolean(false), { back: root });

            expect(stringifyRefuses(root)).toBe(false);
            expect(JsonCycleLocator.findCycle(root)).toBeNull();
        });

        test.each([
            ["Number", Number.prototype],
            ["String", String.prototype],
            ["Boolean", Boolean.prototype],
            ["BigInt", BigInt.prototype],
        ] as const)("an object that only inherits %s's prototype holds no primitive, so it is walked as the object it is and a cycle through it is named", (_, wrapperPrototype) => {
            const lookalike = Object.create(wrapperPrototype) as Node;
            lookalike["self"] = lookalike;

            expect(stringifyRefuses({ lookalike })).toBe(true);
            expect(cycleIn({ lookalike })).toEqual({ path: "$.lookalike.self", referencedPath: "$.lookalike" });
        });

        test.each([
            ["number", "new Number(5)", false],
            ["string, whose indices are keys of its own", "new String('ab')", false],
            ["boolean", "new Boolean(true)", false],
            ["BigInt, which the serialisation then refuses", "Object(5n)", true],
        ] as const)("a boxed %s made in another realm is unwrapped as the serialisation unwraps it, so a property hung on it is never walked", (_, boxedSource, serialisationRefuses) => {
            const root: Node = {};
            const foreignBox = Object.assign(runInNewContext(boxedSource) as object, { back: root });
            root["box"] = foreignBox;

            // Another realm's objects inherit another realm's Object.prototype.
            expect(foreignBox instanceof Object).toBe(false);
            expect(stringifyRefuses(root)).toBe(serialisationRefuses);
            expect(JsonCycleLocator.findCycle(root)).toBeNull();
        });

        test("a Map or a Set is written as {}, so a cycle inside one is never walked", () => {
            const root: Node = {};
            root["lookup"] = new Map([["self", root]]);
            root["members"] = new Set([root]);

            expect(stringifyRefuses(root)).toBe(false);
            expect(JsonCycleLocator.findCycle(root)).toBeNull();
        });

        test("a getter is read like any property, so a cycle it returns is found", () => {
            const root: Node = {};
            Object.defineProperty(root, "parent", { get: () => root, enumerable: true });

            expect(cycleIn(root)).toEqual({ path: "$.parent", referencedPath: "$" });
        });
    });

    describe("it stops where the serialisation stopped", () => {
        test("a BigInt met before any cycle is what JSON.stringify refused, so no cycle is reported", () => {
            const value: Node = { big: 1n };
            value["self"] = value;

            expect(stringifyRefuses(value)).toBe(true);
            expect(JsonCycleLocator.findCycle(value)).toBeNull();
        });

        test("a boxed BigInt is refused the same way", () => {
            const value: Node = { big: Object(1n) };
            value["self"] = value;

            expect(JsonCycleLocator.findCycle(value)).toBeNull();
        });

        test("a cycle met before a BigInt is the refusal, and is reported", () => {
            const value: Node = {};
            value["self"] = value;
            value["big"] = 1n;

            expect(cycleIn(value)).toEqual({ path: "$.self", referencedPath: "$" });
        });

        test("nothing past a BigInt is walked: a value that would expand without end behind it is never touched", () => {
            const expanding = expandingValue(1_000);

            expect(JsonCycleLocator.findCycle({ big: 1n, endless: expanding.value })).toBeNull();
            expect(expanding.calls()).toBe(0);
        });

        test("the walk reads each property and calls each toJSON exactly as often as the serialisation did before failing", () => {
            let reads = 0;
            let toJsonCalls = 0;
            const root: Node = {};

            Object.defineProperty(root, "counted", {
                enumerable: true,
                get: function(): unknown
                {
                    reads += 1;
                    return { nested: [1, 2] };
                },
            });
            root["shaped"] = {
                toJSON: function(): unknown
                {
                    toJsonCalls += 1;
                    return { ok: true };
                },
            };
            root["self"] = root;
            Object.defineProperty(root, "after", {
                enumerable: true,
                get: function(): unknown
                {
                    reads += 1;
                    return "never read by either";
                },
            });

            expect(stringifyRefuses(root)).toBe(true);
            const serialisationCounts = { reads, toJsonCalls };

            reads = 0;
            toJsonCalls = 0;
            cycleIn(root);

            expect({ reads, toJsonCalls }).toEqual(serialisationCounts);
            expect(serialisationCounts).toEqual({ reads: 1, toJsonCalls: 1 });
        });

        test("a toJSON, a getter or a coercion that throws stops the walk with its own error", () => {
            const toJsonFailure = new TypeError("toJSON failed");
            const getterFailure = new RangeError("getter failed");
            const coercionFailure = new TypeError("valueOf failed");

            const throwingGetter: Node = {};
            Object.defineProperty(throwingGetter, "broken", {
                enumerable: true,
                get: function(): never
                {
                    throw getterFailure;
                },
            });

            const throwingBox = Object.assign(new Number(1), {
                valueOf: function(): never
                {
                    throw coercionFailure;
                },
            });

            expect(FailureCapture.thrown(() => JsonCycleLocator.findCycle({ shaped: { toJSON: () => { throw toJsonFailure; } } }))).toBe(toJsonFailure);
            expect(FailureCapture.thrown(() => JsonCycleLocator.findCycle(throwingGetter))).toBe(getterFailure);
            expect(FailureCapture.thrown(() => JsonCycleLocator.findCycle({ count: throwingBox }))).toBe(coercionFailure);
        });

        test("an array proxy reporting a length that is no whole number is walked only as far as ToLength reads it", () => {
            let indexReads = 0;

            const proxyReporting = function(reportedLength: unknown): unknown[]
            {
                return new Proxy(["first", "second", "third"], {
                    get: function(target, key): unknown
                    {
                        if (key === "length")
                        {
                            return reportedLength;
                        }

                        // The toJSON lookup reads a key too; only indices are counted.
                        if (typeof key === "string" && /^\d+$/.test(key))
                        {
                            indexReads += 1;
                        }

                        if (indexReads > 100)
                        {
                            throw new Error("the walk read past the length the serialisation read");
                        }

                        return Reflect.get(target, key);
                    },
                });
            };

            const lengthWithNoNumber: Node = { list: proxyReporting("abc") };
            lengthWithNoNumber["self"] = lengthWithNoNumber;

            expect(cycleIn(lengthWithNoNumber)).toEqual({ path: "$.self", referencedPath: "$" });
            expect(indexReads).toBe(0);

            const fractionalLength: Node = { list: proxyReporting(2.7) };
            fractionalLength["self"] = fractionalLength;

            expect(cycleIn(fractionalLength)).toEqual({ path: "$.self", referencedPath: "$" });
            expect(indexReads).toBe(2);
        });
    });

    describe("its own stack", () => {
        test("a cycle 39,999 objects deep is found without overflowing the call stack, and fast", () => {
            const deepCycle = cyclicChain(39_999);
            const startedAt = performance.now();

            const { path, referencedPath } = cycleIn(deepCycle);

            // Regression: a walk that copies the whole path into each
            // frame is quadratic in the depth, seconds and gigabytes at
            // this one; one segment per frame takes a tenth of a second
            // or less, so the bound leaves a wide margin for a loaded
            // machine.
            expect(performance.now() - startedAt).toBeLessThan(1_000);
            expect(path).toBe(`$${".n".repeat(12)}\u2026${".n".repeat(11)}.back`);
            expect(referencedPath).toBe("$");
        });
    });
});
