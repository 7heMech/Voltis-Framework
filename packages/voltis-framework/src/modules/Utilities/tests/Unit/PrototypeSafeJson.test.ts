import { afterEach, describe, expect, test } from "bun:test";

import { DangerousJsonKeyError } from "#voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";
import { UnremovableJsonKeyError } from "#voltis/modules/Utilities/PrototypeSafeJson/Errors/UnremovableJsonKeyError";
import { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";

/**
 * A naive recursive merge of the shape countless userland helpers and
 * libraries implement — the detonator the sanitised value must never
 * be able to trigger. Deliberately unguarded: THIS is the code the
 * utility protects, not code we control.
 */
function naiveDeepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown>
{
    for (const key in source)
    {
        const sourceValue = source[key];

        if (sourceValue !== null && typeof sourceValue === "object" && Array.isArray(sourceValue) === false)
        {
            const existing = target[key];
            const nestedTarget = existing !== null && typeof existing === "object"
                ? existing as Record<string, unknown>
                : {};

            target[key] = naiveDeepMerge(nestedTarget as Record<string, unknown>, sourceValue as Record<string, unknown>);
        }
        else
        {
            target[key] = sourceValue;
        }
    }

    return target;
}

function captureFailure(run: () => unknown): unknown
{
    try
    {
        run();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to throw, but it returned");
}

// Pollution hygiene: if an assertion above ever fails BECAUSE pollution
// happened, Object.prototype must not stay poisoned for the rest of the
// process — every case uses this canary key, swept here.
afterEach(() => {
    Reflect.deleteProperty(Object.prototype, "polluted");
});

describe("PrototypeSafeJson", () => {
    describe("the hazard itself — why the utility exists", () => {
        test("bare JSON.parse creates an OWN __proto__ data property, and a naive deep-merge detonates it into Object.prototype", () => {
            // The canary: this is the exact escalation the utility
            // closes. Everything below proves the sanitised value can
            // no longer do this.
            const parsed = JSON.parse('{"__proto__": {"polluted": true}}') as Record<string, unknown>;

            expect(Object.hasOwn(parsed, "__proto__")).toBe(true);

            naiveDeepMerge({}, parsed);

            expect(({} as Record<string, unknown>)["polluted"]).toBe(true);
        });
    });

    describe("parse() with strip", () => {
        test("an own __proto__ key is removed at every depth — objects, nested objects, and array elements", () => {
            const parsed = PrototypeSafeJson.parse<Record<string, unknown>>(
                '{"__proto__": {"a": 1}, "keep": 1, "nested": {"__proto__": {"b": 2}, "inner": true}, '
                + '"list": [{"__proto__": {"c": 3}, "element": 1}]}',
                { dangerousKeys: "strip" }
            );

            expect(Object.hasOwn(parsed, "__proto__")).toBe(false);
            expect(Object.hasOwn(parsed["nested"] as object, "__proto__")).toBe(false);
            expect(Object.hasOwn((parsed["list"] as object[])[0] as object, "__proto__")).toBe(false);

            expect(parsed["keep"]).toBe(1);
            expect((parsed["nested"] as Record<string, unknown>)["inner"]).toBe(true);
            expect(((parsed["list"] as object[])[0] as Record<string, unknown>)["element"]).toBe(1);
        });

        test("a constructor key carrying an object that owns prototype is removed — the deep-merge escalation shape", () => {
            const parsed = PrototypeSafeJson.parse<Record<string, unknown>>(
                '{"constructor": {"prototype": {"polluted": true}}, "keep": 2}',
                { dangerousKeys: "strip" }
            );

            expect(Object.hasOwn(parsed, "constructor")).toBe(false);
            expect(parsed["keep"]).toBe(2);
        });

        test("innocent shapes pass untouched — a constructor STRING, a constructor object without prototype, and a standalone prototype key are ordinary data", () => {
            const parsed = PrototypeSafeJson.parse<Record<string, unknown>>(
                '{"constructor": "CalendarEvent", "meta": {"constructor": {"name": "x"}}, "prototype": "chain"}',
                { dangerousKeys: "strip" }
            );

            expect(parsed["constructor"]).toBe("CalendarEvent");
            expect(parsed["meta"]).toEqual({ constructor: { name: "x" } });
            expect(parsed["prototype"]).toBe("chain");
        });

        test("a stripped value can no longer pollute — the same naive deep-merge and Object.assign leave every prototype clean", () => {
            const parsed = PrototypeSafeJson.parse<Record<string, unknown>>(
                '{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}, "keep": 3}',
                { dangerousKeys: "strip" }
            );

            naiveDeepMerge({}, parsed);
            const assigned = Object.assign({}, parsed);

            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
            expect(Object.getPrototypeOf(assigned)).toBe(Object.prototype);
            expect(assigned["keep"]).toBe(3);
        });

        test("primitives, arrays and null parse exactly as JSON.parse would", () => {
            expect(PrototypeSafeJson.parse<string>('"text"', { dangerousKeys: "strip" })).toBe("text");
            expect(PrototypeSafeJson.parse<number>("41", { dangerousKeys: "strip" })).toBe(41);
            expect(PrototypeSafeJson.parse<null>("null", { dangerousKeys: "strip" })).toBe(null);
            expect(PrototypeSafeJson.parse<(number | number[])[]>("[1, [2, 3]]", { dangerousKeys: "strip" }))
                .toEqual([1, [2, 3]]);
        });
    });

    describe("parse() with reject — the default", () => {
        test("an own __proto__ key throws DangerousJsonKeyError naming the key and its containing path", () => {
            const failure = captureFailure(() =>
                PrototypeSafeJson.parse('{"settings": {"__proto__": {"a": 1}}}')
            );

            expect(failure).toBeInstanceOf(DangerousJsonKeyError);
            expect((failure as DangerousJsonKeyError).keyName).toBe("__proto__");
            expect((failure as DangerousJsonKeyError).jsonPath).toBe("$.settings");
            expect((failure as DangerousJsonKeyError).message).toContain("prototype-pollution vector");
        });

        test("the dangerous constructor shape throws too — and reject is the DEFAULT, no options needed", () => {
            const failure = captureFailure(() =>
                PrototypeSafeJson.parse('{"constructor": {"prototype": {}}}')
            );

            expect(failure).toBeInstanceOf(DangerousJsonKeyError);
            expect((failure as DangerousJsonKeyError).keyName).toBe("constructor");
        });

        test("clean documents parse under reject without interference", () => {
            expect(PrototypeSafeJson.parse<Record<string, unknown>>('{"a": {"b": [1, "x"]}}'))
                .toEqual({ a: { b: [1, "x"] } });
        });
    });

    describe("sanitise() — structures a library already parsed", () => {
        test("walks IN PLACE and returns the same reference, stripping vectors wherever they sit", () => {
            const alreadyParsed = JSON.parse(
                '[{"__proto__": {"a": 1}, "keep": true}, {"constructor": {"prototype": {}}}]'
            ) as Record<string, unknown>[];

            const sanitised = PrototypeSafeJson.sanitise(alreadyParsed, { dangerousKeys: "strip" });

            expect(sanitised).toBe(alreadyParsed);
            expect(Object.hasOwn(alreadyParsed[0], "__proto__")).toBe(false);
            expect(alreadyParsed[0]["keep"]).toBe(true);
            expect(Object.hasOwn(alreadyParsed[1], "constructor")).toBe(false);
        });

        test("a cyclic structure settles instead of recursing forever — non-JSON object graphs are legal input", () => {
            const cyclic: Record<string, unknown> = { keep: 1 };
            cyclic["self"] = cyclic;

            expect(PrototypeSafeJson.sanitise(cyclic, { dangerousKeys: "strip" })).toBe(cyclic);
            expect(cyclic["keep"]).toBe(1);
        });
    });

    describe("strip when removal is impossible — frozen and sealed carriers", () => {
        test("a frozen carrier throws UnremovableJsonKeyError instead of silently returning the value still armed", () => {
            // Freezing the SOURCE defuses nothing — a polluting merge
            // reads the source and writes the target — so a strip that
            // cannot delete must refuse, never pass the value through.
            const frozen = Object.freeze(
                JSON.parse('{"__proto__": {"polluted": true}, "keep": 1}') as Record<string, unknown>
            );

            const failure = captureFailure(() =>
                PrototypeSafeJson.sanitise(frozen, { dangerousKeys: "strip" })
            );

            expect(failure).toBeInstanceOf(UnremovableJsonKeyError);
            expect((failure as UnremovableJsonKeyError).keyName).toBe("__proto__");
            expect((failure as UnremovableJsonKeyError).jsonPath).toBe("$");
            expect((failure as UnremovableJsonKeyError).message).toContain("could not remove");
        });

        test("the refusal is part of the DangerousJsonKeyError family — one instanceof covers both actions' throws", () => {
            const frozen = Object.freeze(
                JSON.parse('{"__proto__": {"a": 1}}') as Record<string, unknown>
            );

            const failure = captureFailure(() =>
                PrototypeSafeJson.sanitise(frozen, { dangerousKeys: "strip" })
            );

            expect(failure).toBeInstanceOf(DangerousJsonKeyError);
        });

        test("a sealed carrier of the dangerous constructor shape refuses the same way — seal also makes properties non-configurable", () => {
            const sealed = Object.seal(
                JSON.parse('{"constructor": {"prototype": {"polluted": true}}}') as Record<string, unknown>
            );

            const failure = captureFailure(() =>
                PrototypeSafeJson.sanitise(sealed, { dangerousKeys: "strip" })
            );

            expect(failure).toBeInstanceOf(UnremovableJsonKeyError);
            expect((failure as UnremovableJsonKeyError).keyName).toBe("constructor");
        });

        test("a frozen object nested under a mutable root is refused with the nested path", () => {
            const root = JSON.parse('{"settings": {"__proto__": {"a": 1}}}') as Record<string, unknown>;
            Object.freeze(root["settings"]);

            const failure = captureFailure(() =>
                PrototypeSafeJson.sanitise(root, { dangerousKeys: "strip" })
            );

            expect(failure).toBeInstanceOf(UnremovableJsonKeyError);
            expect((failure as UnremovableJsonKeyError).jsonPath).toBe("$.settings");
        });

        test("Object.preventExtensions alone does NOT defeat the strip — properties stay configurable and the key is removed", () => {
            const nonExtensible = Object.preventExtensions(
                JSON.parse('{"__proto__": {"a": 1}, "keep": 1}') as Record<string, unknown>
            );

            PrototypeSafeJson.sanitise(nonExtensible, { dangerousKeys: "strip" });

            expect(Object.hasOwn(nonExtensible, "__proto__")).toBe(false);
            expect(nonExtensible["keep"]).toBe(1);
        });

        test("a frozen ARRAY whose mutable element carries the vector still strips — only the key's own carrier must be mutable", () => {
            const frozenList = Object.freeze(
                JSON.parse('[{"__proto__": {"a": 1}, "element": 1}]') as Record<string, unknown>[]
            );

            PrototypeSafeJson.sanitise(frozenList, { dangerousKeys: "strip" });

            expect(Object.hasOwn(frozenList[0], "__proto__")).toBe(false);
            expect(frozenList[0]["element"]).toBe(1);
        });

        test("reject on a frozen carrier throws the BASE error, not the removal subclass — detection precedes any delete", () => {
            const frozen = Object.freeze(
                JSON.parse('{"__proto__": {"a": 1}}') as Record<string, unknown>
            );

            const failure = captureFailure(() => PrototypeSafeJson.sanitise(frozen));

            expect(failure).toBeInstanceOf(DangerousJsonKeyError);
            expect(failure instanceof UnremovableJsonKeyError).toBe(false);
            expect((failure as DangerousJsonKeyError).message).toContain("prototype-pollution vector");
        });
    });
});

describe("PrototypeSafeJson — any depth JSON.parse reads", () => {
    // Regression: the recursive walk overflowed the call stack on a document
    // nested 100,000 deep, which JSON.parse reads, throwing RangeError.
    test("parse() reads a document nested 100,000 deep without overflowing the call stack", () => {
        const parsed = PrototypeSafeJson.parse<unknown[]>(`${"[".repeat(100_000)}${"]".repeat(100_000)}`);

        expect(Array.isArray(parsed)).toBe(true);
    });

    test("a dangerous key deep in such a document is still refused, naming where it sits", () => {
        const failure = captureFailure(() => PrototypeSafeJson.parse(`${"[".repeat(5_000)}{"__proto__":{}}${"]".repeat(5_000)}`));

        expect(failure).toBeInstanceOf(DangerousJsonKeyError);
        expect((failure as DangerousJsonKeyError).jsonPath).toBe(`$${"[0]".repeat(5_000)}`);
    });

    test("the first dangerous key in the document's order is the one refused", () => {
        const failure = captureFailure(() => PrototypeSafeJson.parse('{"a":[{"ok":1},{"__proto__":{}}],"b":{"__proto__":{}}}'));

        expect((failure as DangerousJsonKeyError).jsonPath).toBe("$.a[1]");
    });

    test("the strip action takes a dangerous key out deep in such a document and keeps the rest", () => {
        const parsed = PrototypeSafeJson.parse<unknown[]>(
            `${"[".repeat(5_000)}{"__proto__":{"polluted":true},"kept":1}${"]".repeat(5_000)}`,
            { dangerousKeys: "strip" }
        );

        let innermost: unknown = parsed;

        while (Array.isArray(innermost))
        {
            innermost = innermost[0];
        }

        expect(Object.hasOwn(innermost as object, "__proto__")).toBe(false);
        expect(innermost).toEqual({ kept: 1 });
    });
});
