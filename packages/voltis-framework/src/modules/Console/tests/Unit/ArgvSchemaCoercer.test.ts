import { describe, expect, test } from "bun:test";

import { ArgvSchemaCoercer } from "#voltis/modules/Console/Validation/ArgvSchemaCoercer";
import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * The argv-side schema-guided coercer. Argv values arrive as
 * wire-level strings (arrays of them for array fields, booleans for
 * flags), so the coercer nudges strings towards the schema's declared
 * number/boolean fields — and, critically, follows the NON-FIXING
 * contract: an uncoercible string passes through unchanged so the
 * field's own type check fires with a message that references the
 * real input rather than a synthesised `NaN` / `Infinity`.
 */

function createMixedSchema()
{
    return v.schema({
        count:   v.number().required(),
        force:   v.boolean().required(),
        ports:   v.array(v.number()),
        toggles: v.array(v.boolean()),
        label:   v.string().required(),
    });
}

function coerceSingle(fieldName: string, value: unknown): unknown
{
    return ArgvSchemaCoercer.coerce({ [fieldName]: value }, createMixedSchema())[fieldName];
}

describe("ArgvSchemaCoercer", () => {
    describe("NumberField coercion — the ValueCoercer.toNumber contract over argv strings", () => {
        test("an integer string becomes the corresponding number", () => {
            expect(coerceSingle("count", "42")).toBe(42);
        });

        test("a decimal string becomes a float", () => {
            expect(coerceSingle("count", "3.14")).toBe(3.14);
        });

        test("a negative string (the '-5' token shape argv produces) becomes a negative number", () => {
            expect(coerceSingle("count", "-5")).toBe(-5);
        });

        test("scientific notation is accepted by the Number() grammar", () => {
            expect(coerceSingle("count", "1e3")).toBe(1000);
        });

        test("a hex literal is accepted by the Number() grammar", () => {
            expect(coerceSingle("count", "0x10")).toBe(16);
        });

        test("surrounding whitespace is tolerated by the Number() grammar", () => {
            expect(coerceSingle("count", " 42 ")).toBe(42);
        });

        test("a non-numeric string passes through unchanged so the number field's own type check can name the real input", () => {
            const coerced = coerceSingle("count", "abc");

            expect(coerced).toBe("abc");
            expect(typeof coerced).toBe("string");
        });

        test("an empty string is never synthesised into 0 — it passes through unchanged", () => {
            expect(coerceSingle("count", "")).toBe("");
        });

        test("a whitespace-only string passes through unchanged", () => {
            expect(coerceSingle("count", "  ")).toBe("  ");
        });

        test("the literal string 'NaN' passes through unchanged rather than becoming the NaN value", () => {
            const coerced = coerceSingle("count", "NaN");

            expect(coerced).toBe("NaN");
            expect(typeof coerced).toBe("string");
        });

        test("the literal strings 'Infinity' and '-Infinity' pass through unchanged rather than becoming non-finite numbers", () => {
            expect(coerceSingle("count", "Infinity")).toBe("Infinity");
            expect(coerceSingle("count", "-Infinity")).toBe("-Infinity");
        });

        test("an overflowing scientific-notation string ('1e1000' → Infinity) passes through unchanged", () => {
            expect(coerceSingle("count", "1e1000")).toBe("1e1000");
        });

        test("a surrogate-pair string passes through byte-identical — no truncation or replacement of the emoji", () => {
            const coerced = coerceSingle("count", "\u{1F642}") as string;

            expect(coerced).toBe("\u{1F642}");
            expect(coerced.length).toBe(2);
            expect(coerced.charCodeAt(0)).toBe(0xD83D);
            expect(coerced.charCodeAt(1)).toBe(0xDE42);
        });
    });

    describe("BooleanField coercion — the closed ValueCoercer.toBoolean literal sets", () => {
        test("every accepted true literal ('true', '1', 'yes', 'on') becomes boolean true", () => {
            for (const literal of ["true", "1", "yes", "on"])
            {
                expect(coerceSingle("force", literal)).toBe(true);
            }
        });

        test("every accepted false literal ('false', '0', 'no', 'off', '') becomes boolean false", () => {
            for (const literal of ["false", "0", "no", "off", ""])
            {
                expect(coerceSingle("force", literal)).toBe(false);
            }
        });

        test("literals match case-insensitively and after trimming", () => {
            expect(coerceSingle("force", "TRUE")).toBe(true);
            expect(coerceSingle("force", " on ")).toBe(true);
            expect(coerceSingle("force", " OFF ")).toBe(false);
        });

        test("a string outside the closed sets passes through unchanged so the boolean field's type check fires", () => {
            expect(coerceSingle("force", "maybe")).toBe("maybe");
            expect(coerceSingle("force", "TruE-ish")).toBe("TruE-ish");
            expect(coerceSingle("force", "2")).toBe("2");
        });
    });

    describe("ArrayField item coercion over string arrays", () => {
        test("each string item is coerced against the array's item validator", () => {
            expect(coerceSingle("ports", ["8080", "9090"])).toEqual([8080, 9090]);
        });

        test("uncoercible items pass through unchanged inside an otherwise coerced array", () => {
            expect(coerceSingle("ports", ["8080", "abc", "9090"])).toEqual([8080, "abc", 9090]);
        });

        test("boolean item validators coerce accepted literals and pass the rest through", () => {
            expect(coerceSingle("toggles", ["yes", "nope"])).toEqual([true, "nope"]);
        });

        test("coercion maps into a fresh array — the input array is never mutated", () => {
            const inputArray = ["8080", "9090"];

            const coerced = coerceSingle("ports", inputArray);

            expect(coerced).not.toBe(inputArray);
            expect(inputArray).toEqual(["8080", "9090"]);
        });

        test("a single string handed to an array field is not item-coerced — it passes through for the array type check to reject", () => {
            expect(coerceSingle("ports", "8080")).toBe("8080");
        });
    });

    describe("non-string values and unmatched fields pass through untouched", () => {
        test("a value that is already a number is left alone by a number field", () => {
            expect(coerceSingle("count", 42)).toBe(42);
        });

        test("a boolean flag value is left alone by a boolean field", () => {
            expect(coerceSingle("force", true)).toBe(true);
            expect(coerceSingle("force", false)).toBe(false);
        });

        test("a boolean handed to a number field is left alone — only strings are ever nudged", () => {
            expect(coerceSingle("count", true)).toBe(true);
        });

        test("undefined (an omitted optional option) passes through untouched", () => {
            expect(coerceSingle("count", undefined)).toBeUndefined();
        });

        test("a string field never coerces — numeric-looking strings stay strings", () => {
            expect(coerceSingle("label", "42")).toBe("42");
        });

        test("a field with no schema entry passes through unchanged and stays present in the output", () => {
            const coerced = ArgvSchemaCoercer.coerce({ unknownField: "123" }, createMixedSchema());

            expect(Object.hasOwn(coerced, "unknownField")).toBe(true);
            expect(coerced.unknownField).toBe("123");
        });
    });

    describe("record hygiene", () => {
        test("coercion builds a fresh record and never mutates the input — a frozen parsed record is accepted", () => {
            const parsedValues = Object.freeze({ count: "42", force: "yes" });

            const coerced = ArgvSchemaCoercer.coerce(parsedValues, createMixedSchema());

            expect(coerced).not.toBe(parsedValues);
            expect(coerced.count).toBe(42);
            expect(parsedValues.count).toBe("42");
            expect(parsedValues.force).toBe("yes");
        });

        test("an empty parsed record coerces to an empty record", () => {
            const coerced = ArgvSchemaCoercer.coerce({}, createMixedSchema());

            expect(Object.keys(coerced)).toEqual([]);
        });
    });

    describe("prototype safety — hostile key shapes must never pollute", () => {
        test("a string-valued '__proto__' key lands as inert own data: Object.prototype is untouched and no prototype is overridden", () => {
            // JSON.parse is the one reliable way to build an OWN
            // "__proto__" data key — an object literal would invoke the
            // inherited setter instead.
            const hostileValues = JSON.parse("{\"__proto__\": \"polluted\", \"count\": \"1\"}") as Record<string, unknown>;

            const coerced = ArgvSchemaCoercer.coerce(hostileValues, createMixedSchema());

            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.hasOwn(coerced, "__proto__")).toBe(true);
            expect(Object.getOwnPropertyDescriptor(coerced, "__proto__")?.value).toBe("polluted");
            expect(coerced.count).toBe(1);
        });

        test("an array-valued '__proto__' key cannot hijack the output record's prototype chain", () => {
            // Before the coercer wrote into a null-prototype container,
            // an array assigned to "__proto__" flowed into the inherited
            // setter and became the returned record's [[Prototype]].
            const hostileValues = JSON.parse("{\"__proto__\": [\"1\"], \"count\": \"2\"}") as Record<string, unknown>;

            const coerced = ArgvSchemaCoercer.coerce(hostileValues, createMixedSchema());

            expect(Array.isArray(Object.getPrototypeOf(coerced))).toBe(false);
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.getOwnPropertyDescriptor(coerced, "__proto__")?.value).toEqual(["1"]);
            expect(coerced.count).toBe(2);
        });

        test("a schema genuinely declaring a '__proto__' field (via a computed key, so it is an own shape key) still coerces it as a normal field", () => {
            const dunderSchema = v.schema({
                ["__proto__"]: v.number().required(),
            });

            const coerced = ArgvSchemaCoercer.coerce(
                JSON.parse("{\"__proto__\": \"42\"}") as Record<string, unknown>,
                dunderSchema
            );

            expect(Object.getOwnPropertyDescriptor(coerced, "__proto__")?.value).toBe(42);
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        });

        test("a 'constructor' key is treated as plain data — Object.prototype.constructor never masquerades as its field validator", () => {
            const coerced = ArgvSchemaCoercer.coerce({ constructor: "x" }, createMixedSchema());

            expect(coerced["constructor"]).toBe("x");
            expect(typeof coerced["constructor"]).toBe("string");
        });
    });
});
