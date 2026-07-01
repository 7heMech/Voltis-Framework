import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";

// Security-critical coverage for BracketKeyExpander. The expander consumes untrusted, flat
// bracket-notation input (form bodies, query strings) where an attacker controls every key.
// Three guarantees matter here and are pinned precisely:
//
//   1. PROTOTYPE-POLLUTION is NEUTRALISED, never rejected: `__proto__`, `constructor`, and
//      `prototype` keys are written as OWN enumerable data onto null-prototype containers via
//      Object.defineProperty, so no prototype is ever mutated. The dangerous key survives as a
//      harmless own value — the value is preserved, the attack is defused.
//   2. CONTAINERS are null-prototype at EVERY level (so a polluting write has no prototype to
//      reach), while ARRAY nodes are real Arrays.
//   3. LEAF values are OPAQUE and pass through by reference — only null-prototype objects built
//      by the expander are containers; a File, a Date, or a plain `{}` value is a leaf.
//
// The global-pollution canaries below are load-bearing: each asserts that a FRESH object and the
// shared Object.prototype / Array.prototype were untouched after expanding a hostile key. If the
// expander ever regresses to plain-object containers or `container[key] = value` assignment, these
// fail loudly rather than silently corrupting every object in the process.

// Reading a `__proto__` OWN value must never go through `result.__proto__` — that getter returns
// the prototype, not the own data property. Go through the descriptor to read what was actually
// stored. Returns `undefined` when the key is absent (no own property), distinguishing "stored as
// own data" from "leaked onto the prototype".
function ownValue(target: object, key: string): unknown
{
    const descriptor = Object.getOwnPropertyDescriptor(target, key);

    return descriptor === undefined ? undefined : descriptor.value;
}

function expand(entries: ReadonlyArray<readonly [string, unknown]>): Record<string, unknown>
{
    return new BracketKeyExpander().expand(entries);
}

describe("BracketKeyExpander — prototype-pollution neutralisation", () => {
    // Object.prototype and Array.prototype are process-wide singletons; a single polluting write
    // would leak into every object/array for the rest of the process. Snapshot the keys we probe
    // before each test and assert they are pristine after — and actively scrub them afterwards so
    // a failure in one test cannot cascade into unrelated suites.
    const POLLUTION_PROBE_KEYS: readonly string[] = ["polluted", "x", "yes", "isAdmin", "y"];

    function assertGlobalsUnpolluted(): void
    {
        const freshObject: Record<string, unknown> = {};
        const freshArray: unknown[] = [];

        for (const probeKey of POLLUTION_PROBE_KEYS)
        {
            // A fresh object/array must not have inherited any attacker-supplied member.
            expect((freshObject as Record<string, unknown>)[probeKey]).toBeUndefined();
            expect((freshArray as unknown as Record<string, unknown>)[probeKey]).toBeUndefined();

            // The shared prototypes must own none of the probe keys.
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, probeKey)).toBe(false);
            expect(Object.prototype.hasOwnProperty.call(Array.prototype, probeKey)).toBe(false);
        }
    }

    beforeEach(() => {
        assertGlobalsUnpolluted();
    });

    afterEach(() => {
        for (const probeKey of POLLUTION_PROBE_KEYS)
        {
            delete (Object.prototype as Record<string, unknown>)[probeKey];
            delete (Array.prototype as unknown as Record<string, unknown>)[probeKey];
        }
    });

    describe("the classic __proto__[polluted]=yes payload", () => {
        test("stores '__proto__' as an OWN enumerable data property holding a nested container, never touching any prototype", () => {
            const result = expand([["__proto__[polluted]", "yes"]]);

            // The own '__proto__' key holds a real nested container; reach it via the descriptor,
            // because `result.__proto__` would resolve the prototype getter (which is null here).
            const protoOwnValue = ownValue(result, "__proto__") as Record<string, unknown>;

            expect(protoOwnValue).toBeDefined();
            expect(ownValue(protoOwnValue, "polluted")).toBe("yes");

            // '__proto__' is OWN and ENUMERABLE — it is data, not a prototype link.
            expect(Reflect.ownKeys(result)).toContain("__proto__");
            expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.enumerable).toBe(true);
        });

        test("the prototype chain remains null — the write reached own data, not the prototype slot", () => {
            const result = expand([["__proto__[polluted]", "yes"]]);

            expect(Object.getPrototypeOf(result)).toBeNull();
        });

        test("Regression: prototype pollution — no fresh object inherits 'polluted' and Object.prototype is untouched", () => {
            expand([["__proto__[polluted]", "yes"]]);

            // The load-bearing canary: if the engine had done `container.__proto__ = {...}` on a
            // plain object, this fresh object would now carry 'polluted'.
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
        });
    });

    describe("'__proto__' as a bare root key", () => {
        test("a scalar at the bare '__proto__' key becomes own data and never replaces the prototype", () => {
            const result = expand([["__proto__", "evil"]]);

            expect(ownValue(result, "__proto__")).toBe("evil");
            // Object.getPrototypeOf reports the real prototype; assigning a string to the own
            // '__proto__' data slot must not have changed it from null.
            expect(Object.getPrototypeOf(result)).toBeNull();
        });

        test("Regression: bare __proto__ scalar does not leak onto Object.prototype", () => {
            expand([["__proto__", "evil"]]);

            expect(({} as Record<string, unknown>).__proto__).toBe(Object.prototype);
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, "evil")).toBe(false);
        });
    });

    describe("'__proto__' as a NESTED segment (a[__proto__]=x)", () => {
        test("the dangerous segment becomes own data on the inner null-prototype container", () => {
            const result = expand([["a[__proto__]", "x"]]);

            const inner = result.a as Record<string, unknown>;

            expect(Object.getPrototypeOf(inner)).toBeNull();
            expect(ownValue(inner, "__proto__")).toBe("x");
            expect(Reflect.ownKeys(inner)).toContain("__proto__");
        });

        test("Regression: nested __proto__ segment does not pollute Object.prototype with 'x'", () => {
            expand([["a[__proto__]", "x"]]);

            expect(({} as Record<string, unknown>).x).toBeUndefined();
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, "x")).toBe(false);
        });

        test("a deeper a[__proto__][polluted]=yes builds nested own data without reaching any prototype", () => {
            const result = expand([["a[__proto__][polluted]", "yes"]]);

            const inner = result.a as Record<string, unknown>;
            const protoLevel = ownValue(inner, "__proto__") as Record<string, unknown>;

            expect(Object.getPrototypeOf(protoLevel)).toBeNull();
            expect(ownValue(protoLevel, "polluted")).toBe("yes");
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        });
    });

    describe("'constructor' and 'prototype' keys (the other two pollution vectors)", () => {
        test("'constructor' as a root key becomes own data — the constructor link is not the function value", () => {
            const result = expand([["constructor", "evil"]]);

            expect(ownValue(result, "constructor")).toBe("evil");
            // A null-prototype object has no inherited 'constructor'; our own data is the only one.
            expect(Reflect.ownKeys(result)).toContain("constructor");
        });

        test("constructor[prototype][isAdmin]=true builds nested own data, polluting neither Object nor Function", () => {
            const result = expand([["constructor[prototype][isAdmin]", "true"]]);

            const constructorLevel = ownValue(result, "constructor") as Record<string, unknown>;
            const prototypeLevel = ownValue(constructorLevel, "prototype") as Record<string, unknown>;

            expect(Object.getPrototypeOf(constructorLevel)).toBeNull();
            expect(Object.getPrototypeOf(prototypeLevel)).toBeNull();
            expect(ownValue(prototypeLevel, "isAdmin")).toBe("true");

            // Neither the shared Object.prototype nor any plain object gained 'isAdmin'.
            expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, "isAdmin")).toBe(false);
        });

        test("'prototype' as a nested segment is stored verbatim as own data", () => {
            const result = expand([["a[prototype]", "x"]]);

            const inner = result.a as Record<string, unknown>;

            expect(ownValue(inner, "prototype")).toBe("x");
            expect(Reflect.ownKeys(inner)).toContain("prototype");
        });
    });

    describe("ADVERSARIAL: pollution vectors combined with array markers and nesting", () => {
        test("__proto__[] (an array append under the dangerous key) builds a real Array as own data, no prototype touched", () => {
            const result = expand([
                ["__proto__[]", "first"],
                ["__proto__[]", "second"],
            ]);

            const protoArray = ownValue(result, "__proto__") as unknown[];

            expect(Array.isArray(protoArray)).toBe(true);
            expect(protoArray).toEqual(["first", "second"]);
            // Real arrays carry Array.prototype; that is correct and must stay pristine globally.
            expect(Array.prototype.hasOwnProperty.call(Array.prototype, "0")).toBe(false);
            expect(([] as unknown as Record<string, unknown>).first).toBeUndefined();
        });

        test("a[0][__proto__]=x — pollution segment nested inside an array element stays own data", () => {
            const result = expand([["a[0][__proto__]", "x"]]);

            const array = result.a as Record<string, unknown>[];

            expect(Array.isArray(array)).toBe(true);
            expect(Object.getPrototypeOf(array[0])).toBeNull();
            expect(ownValue(array[0], "__proto__")).toBe("x");
            expect(({} as Record<string, unknown>).x).toBeUndefined();
        });

        test("__proto__[constructor][prototype]=y — stacked vectors in one key pollute nothing global", () => {
            const result = expand([["__proto__[constructor][prototype]", "y"]]);

            const protoLevel = ownValue(result, "__proto__") as Record<string, unknown>;
            const constructorLevel = ownValue(protoLevel, "constructor") as Record<string, unknown>;

            expect(Object.getPrototypeOf(protoLevel)).toBeNull();
            expect(Object.getPrototypeOf(constructorLevel)).toBeNull();
            expect(ownValue(constructorLevel, "prototype")).toBe("y");

            expect(({} as Record<string, unknown>).y).toBeUndefined();
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, "y")).toBe(false);
            expect(Object.prototype.hasOwnProperty.call(Array.prototype, "y")).toBe(false);
        });
    });
});

describe("BracketKeyExpander — null-prototype containers at every level", () => {
    test("the root result object is null-prototype", () => {
        const result = expand([["a", "1"]]);

        expect(Object.getPrototypeOf(result)).toBeNull();
    });

    test("an empty-input result is still a null-prototype object", () => {
        const result = expand([]);

        expect(Object.getPrototypeOf(result)).toBeNull();
        expect(Reflect.ownKeys(result)).toEqual([]);
    });

    test("a nested object node is also null-prototype, level after level", () => {
        const result = expand([["a[b][c]", "v"]]);

        const level1 = result.a as Record<string, unknown>;
        const level2 = level1.b as Record<string, unknown>;

        expect(Object.getPrototypeOf(result)).toBeNull();
        expect(Object.getPrototypeOf(level1)).toBeNull();
        expect(Object.getPrototypeOf(level2)).toBeNull();
    });

    test("an array node is a REAL Array (Array.prototype), not a null-prototype object", () => {
        const result = expand([
            ["tags[]", "a"],
            ["tags[]", "b"],
        ]);

        const tags = result.tags;

        expect(Array.isArray(tags)).toBe(true);
        expect(Object.getPrototypeOf(tags)).toBe(Array.prototype);
    });

    test("an object nested INSIDE an array element is null-prototype while its array parent is a real Array", () => {
        const result = expand([
            ["items[0][sku]", "A"],
            ["items[1][sku]", "B"],
        ]);

        const items = result.items as Record<string, unknown>[];

        expect(Array.isArray(items)).toBe(true);
        expect(Object.getPrototypeOf(items)).toBe(Array.prototype);
        expect(Object.getPrototypeOf(items[0])).toBeNull();
        expect(Object.getPrototypeOf(items[1])).toBeNull();
    });
});

describe("BracketKeyExpander — opaque leaf pass-through by reference", () => {
    // The expander never inspects or clones a leaf value; only the null-prototype containers it
    // builds are recursed into. A File proves the multipart case; a Date and a plain `{}` prove
    // that a NON-null-prototype object value is a leaf, not a container to descend into.

    test("a File at the top level passes through by reference, untouched", () => {
        const file = new File(["data"], "avatar.png");
        const result = expand([["f", file]]);

        expect(result.f).toBe(file);
    });

    test("a File nested under an object key passes through by reference (profile[avatar])", () => {
        const file = new File(["data"], "avatar.png");
        const result = expand([["profile[avatar]", file]]);

        const profile = result.profile as Record<string, unknown>;

        expect(Object.getPrototypeOf(profile)).toBeNull();
        expect(profile.avatar).toBe(file);
    });

    test("a File inside an array element passes through by reference, and the array is a real Array", () => {
        const file = new File(["data"], "avatar.png");
        const result = expand([["files[]", file]]);

        const files = result.files as unknown[];

        expect(Array.isArray(files)).toBe(true);
        expect(files).toHaveLength(1);
        expect(files[0]).toBe(file);
    });

    test("a Date value is treated as a LEAF and passes through by reference (proving only null-proto objects are containers)", () => {
        const date = new Date("2026-06-30T00:00:00.000Z");
        const result = expand([["createdAt", date]]);

        expect(result.createdAt).toBe(date);
        // Not descended into: a Date has Date.prototype, so it is opaque, not a container.
        expect(Object.getPrototypeOf(result.createdAt)).toBe(Date.prototype);
    });

    test("a plain `{}` object VALUE is a leaf passed through by reference — it has Object.prototype, so it is not a container", () => {
        const plainObjectValue: Record<string, unknown> = { existing: "kept" };
        const result = expand([["payload", plainObjectValue]]);

        // Same reference, untouched — the expander did not recurse into it or rebuild it null-proto.
        expect(result.payload).toBe(plainObjectValue);
        expect(Object.getPrototypeOf(result.payload)).toBe(Object.prototype);
        expect((result.payload as Record<string, unknown>).existing).toBe("kept");
    });

    test("a File leaf stored under the dangerous '__proto__' key is still own data passed by reference", () => {
        const file = new File(["data"], "avatar.png");
        const result = expand([["__proto__", file]]);

        expect(ownValue(result, "__proto__")).toBe(file);
        expect(Object.getPrototypeOf(result)).toBeNull();
    });
});
