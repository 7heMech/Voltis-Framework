import { describe, expect, test } from "bun:test";

import { InputValueCoercer } from "@voltis/modules/Http/Inputs/InputValueCoercer";
import { v } from "@voltis/modules/Validation/Helpers/v";

// The coercer sits between wire-level strings (query params, form
// fields, route params) and the strict `v.*` validators. Its single
// public contract is `coerceForValidator(value, validator)` and the
// rules are deliberately narrow:
//   - Non-string values are never touched (JSON values arrive
//     pre-typed; coercion would corrupt them).
//   - Only `NumberField` and `BooleanField` ever coerce — those are
//     the two validators with documented "no string coercion" guards
//     that would otherwise reject every numeric/boolean wire value
//     out of hand.
//   - When coercion can't produce a clean value (`"abc"` for a
//     number, `"maybe"` for a boolean), the raw string passes through
//     so the validator emits its real, field-specific error message.
//
// Every test below pins one of those rules. Coverage is exhaustive
// because the coercer is small and load-bearing — every input
// accessor (`request.query.as`, `request.body.as`, `request.paramAs`)
// runs through it.

describe("InputValueCoercer", () => {
    describe("non-string values pass through untouched", () => {
        // JSON bodies deliver values that already have their runtime
        // type (`{ "age": 25 }` arrives as the number `25`). Touching
        // those values would either be a no-op or actively destructive
        // (e.g. coercing a number through `Number(...)` is meaningless;
        // coercing a `File` part would error inside `toLowerCase`).
        // The early-return for non-strings is the single defence
        // against both classes of bug.

        test("a raw number passes through to a NumberField unchanged", () => {
            const result = InputValueCoercer.coerceForValidator(42, v.number());

            expect(result).toBe(42);
        });

        test("a raw boolean passes through to a BooleanField unchanged", () => {
            const result = InputValueCoercer.coerceForValidator(true, v.boolean());

            expect(result).toBe(true);
        });

        test("null passes through to any validator unchanged so the validator can apply its own null handling", () => {
            // The validator's `.nullable()` modifier is the only place
            // that decides whether null is acceptable — coercion must
            // never short-circuit that decision.
            const result = InputValueCoercer.coerceForValidator(null, v.number());

            expect(result).toBeNull();
        });

        test("undefined passes through to any validator unchanged so the validator can apply its own optional handling", () => {
            // Same rationale as null — `.optional()` is the validator's
            // decision, not the coercer's.
            const result = InputValueCoercer.coerceForValidator(undefined, v.string());

            expect(result).toBeUndefined();
        });

        test("an object passes through untouched", () => {
            const obj = { nested: true };

            const result = InputValueCoercer.coerceForValidator(obj, v.number());

            // Identity preserved — no defensive cloning that would
            // make this accidentally O(N) on nested payloads.
            expect(result).toBe(obj);
        });

        test("an array passes through untouched", () => {
            const arr = [1, 2, 3];

            const result = InputValueCoercer.coerceForValidator(arr, v.number());

            expect(result).toBe(arr);
        });

        test("a File instance passes through untouched under a boolean field (multipart form-data path)", () => {
            // Multipart form parts can be either string fields or File
            // values. The coercer must not call `toLowerCase` (or any
            // string operation) on a File — that would throw and
            // surface a confusing 500 on an otherwise-valid upload. A
            // boolean field is the one whose coercion lowercases its
            // string.
            const file = new File(["payload"], "upload.txt", { type: "text/plain" });

            const result = InputValueCoercer.coerceForValidator(file, v.boolean());

            expect(result).toBe(file);
        });
    });

    describe("string → number coercion (NumberField)", () => {
        // The NumberField path is the more common of the two — query
        // params like `?page=5` and form fields like `age=30` arrive
        // as strings on the wire even when the schema declares them
        // as numbers. The coercer's job is to bridge that without
        // weakening the validator's own checks.

        test("a positive integer string coerces to a number", () => {
            const result = InputValueCoercer.coerceForValidator("5", v.number());

            expect(result).toBe(5);
        });

        test("a decimal string coerces to a number", () => {
            const result = InputValueCoercer.coerceForValidator("3.14", v.number());

            expect(result).toBe(3.14);
        });

        test("a negative integer string coerces to a number", () => {
            const result = InputValueCoercer.coerceForValidator("-7", v.number());

            expect(result).toBe(-7);
        });

        test("the literal '0' coerces to the number 0 — not a falsy short-circuit", () => {
            // Regression-style pin: a naive `Number(value) || value`
            // implementation would treat `"0"` as falsy and return the
            // string. Verify `0` flows through cleanly so range checks
            // like `.between(0, 100)` work on the lower bound.
            const result = InputValueCoercer.coerceForValidator("0", v.number());

            expect(result).toBe(0);
        });

        test("scientific notation strings coerce (JavaScript's `Number()` handles them)", () => {
            // Documenting the inherited behaviour from `Number()`. If
            // a future change tightened the coercer to reject these,
            // this test would fail and force a deliberate decision.
            const result = InputValueCoercer.coerceForValidator("1e3", v.number());

            expect(result).toBe(1000);
        });

        test("'Infinity' coerces to Infinity (the validator's `.finite()` rule is what rejects it, not the coercer)", () => {
            // The coercer's job is type conversion, not range
            // policy. `v.number().finite()` is the gate that excludes
            // ±Infinity — leaving that responsibility on the
            // validator keeps the two layers cleanly separated.
            const result = InputValueCoercer.coerceForValidator("Infinity", v.number());

            expect(result).toBe(Infinity);
        });

        test("an empty string returns the raw value (NOT the JavaScript footgun `Number(\"\") === 0`)", () => {
            // The canary for the most insidious silent-coercion bug:
            // `Number("")` is `0` in JavaScript, so a query like
            // `?page=` on `v.number()` (no `.min()`) would have
            // silently passed validation with a coerced zero. The
            // coercer rejects the empty string explicitly so the
            // validator sees the string and rejects it with its real
            // type error instead.
            const result = InputValueCoercer.coerceForValidator("", v.number());

            expect(result).toBe("");
        });

        test("a non-numeric string returns the raw value so the validator's type check fires", () => {
            // `Number("abc")` is `NaN`. Returning `NaN` would be the
            // worst outcome: the validator's `.checkType` accepts
            // anything `typeof === "number"`, and NaN technically
            // passes that. We return the string instead so
            // `checkType` rejects it cleanly with "must be a number".
            const result = InputValueCoercer.coerceForValidator("abc", v.number());

            expect(result).toBe("abc");
        });

        test("a partly-numeric string ('5abc') returns the raw value (`Number(\"5abc\") === NaN`)", () => {
            // Pin: JavaScript's `parseInt("5abc")` is `5`, but
            // `Number("5abc")` is `NaN`. We rely on the strict
            // `Number()` form so "5abc" never silently truncates to
            // the integer 5.
            const result = InputValueCoercer.coerceForValidator("5abc", v.number());

            expect(result).toBe("5abc");
        });

        test("a whitespace-only string returns the raw value, NOT silently coerced to 0", () => {
            // Sister canary to the empty-string case above. Without
            // the trimmed-length guard, `Number("   ")` is `0`, so
            // a permissive `v.number()` would silently accept
            // `?page=%20%20` as the integer zero. The guard catches
            // every whitespace-only variant (spaces, tabs, newlines,
            // mixed) and lets the validator reject the raw string.
            expect(InputValueCoercer.coerceForValidator("   ", v.number())).toBe("   ");
            expect(InputValueCoercer.coerceForValidator("\t", v.number())).toBe("\t");
            expect(InputValueCoercer.coerceForValidator("\n", v.number())).toBe("\n");
            expect(InputValueCoercer.coerceForValidator(" \t\n ", v.number())).toBe(" \t\n ");
        });

        test("a numeric string with surrounding whitespace (' 5 ') still coerces to a number", () => {
            // The conservative half of the trimmed-length guard:
            // non-empty trimmed content flows through `Number(value)`
            // unchanged, and `Number(" 5 ")` is `5` natively. Pinning
            // so a future change that swapped the guard for a full
            // `Number(value.trim())` (which would behave the same
            // here) couldn't accidentally reject legitimate input.
            const result = InputValueCoercer.coerceForValidator(" 5 ", v.number());

            expect(result).toBe(5);
        });

        test("inherits the full breadth of `Number()` parsing: hex, leading sign, leading zeros", () => {
            // These are all `Number()` semantics, pinned so the
            // behaviour is documented rather than discovered. The
            // coercer deliberately uses `Number()` (not `parseInt`/
            // `parseFloat`), so `0x10` is 16, a leading `+` is
            // accepted, and leading zeros do NOT trigger octal
            // interpretation (decimal 7, not octal). A reader who
            // expected `?page=0x10` to be rejected as non-numeric
            // should see this and know it coerces to 16 — the
            // validator's range/integer rules are the place to
            // constrain it further, not the coercer.
            expect(InputValueCoercer.coerceForValidator("0x10", v.number())).toBe(16);
            expect(InputValueCoercer.coerceForValidator("+5", v.number())).toBe(5);
            expect(InputValueCoercer.coerceForValidator("007", v.number())).toBe(7);
        });
    });

    describe("string → boolean coercion (BooleanField)", () => {
        // Truthy/falsy token sets are closed and case-insensitive.
        // Anything outside the set passes through so the validator
        // produces a clean "must be a boolean" rejection.

        test("'true' coerces to true", () => {
            const result = InputValueCoercer.coerceForValidator("true", v.boolean());

            expect(result).toBe(true);
        });

        test("'false' coerces to false", () => {
            const result = InputValueCoercer.coerceForValidator("false", v.boolean());

            expect(result).toBe(false);
        });

        test("'1' coerces to true and '0' coerces to false (HTML form checkbox convention)", () => {
            // The most common pair on the wire — HTML checkboxes
            // submit `1` for ticked and omit the key for unticked,
            // so handling `1`/`0` is non-negotiable.
            expect(InputValueCoercer.coerceForValidator("1", v.boolean())).toBe(true);
            expect(InputValueCoercer.coerceForValidator("0", v.boolean())).toBe(false);
        });

        test("'yes'/'no' and 'on'/'off' both coerce — pinning the closed token set", () => {
            // These four are the rest of the accepted set. Adding any
            // new token (`enabled`, `active`, `y`/`n`, ...) would be
            // a deliberate API change that should fail this test.
            expect(InputValueCoercer.coerceForValidator("yes", v.boolean())).toBe(true);
            expect(InputValueCoercer.coerceForValidator("no", v.boolean())).toBe(false);
            expect(InputValueCoercer.coerceForValidator("on", v.boolean())).toBe(true);
            expect(InputValueCoercer.coerceForValidator("off", v.boolean())).toBe(false);
        });

        test("token recognition is case-insensitive ('TRUE', 'True', 'YES', 'Off' all coerce)", () => {
            // Wire-level casing varies by client (HTML form helpers
            // often title-case, JSON-ish form encoders may upper-case).
            // Case-insensitive matching keeps the API forgiving without
            // expanding the token set.
            expect(InputValueCoercer.coerceForValidator("TRUE", v.boolean())).toBe(true);
            expect(InputValueCoercer.coerceForValidator("True", v.boolean())).toBe(true);
            expect(InputValueCoercer.coerceForValidator("YES", v.boolean())).toBe(true);
            expect(InputValueCoercer.coerceForValidator("Off", v.boolean())).toBe(false);
        });

        test("an unrecognised token returns the raw string so the validator rejects it with 'must be a boolean'", () => {
            // The canary for the closed-set guarantee: `"maybe"`,
            // `"2"`, and similar strings are NOT silently coerced to
            // any truthy/falsy value. They pass through unchanged so
            // the validator rejects them with a real type error.
            expect(InputValueCoercer.coerceForValidator("maybe", v.boolean())).toBe("maybe");
            expect(InputValueCoercer.coerceForValidator("2", v.boolean())).toBe("2");
            expect(InputValueCoercer.coerceForValidator("enabled", v.boolean())).toBe("enabled");
        });

        test("the empty string returns the raw value (no token matches)", () => {
            // Mirrors the NumberField empty-string behaviour — an
            // empty value is not a silent default.
            const result = InputValueCoercer.coerceForValidator("", v.boolean());

            expect(result).toBe("");
        });

        test("surrounding whitespace is trimmed before token matching — ' true ' coerces, matching the number path", () => {
            // Booleans tolerate surrounding whitespace exactly like
            // the number path (`Number(" 5 ")` is 5). No boolean
            // token contains whitespace, so trimming only forgives
            // wire-level padding (`?flag= true `) and can never
            // produce a false match — it brings the two coerced types
            // into line.
            expect(InputValueCoercer.coerceForValidator(" true ", v.boolean())).toBe(true);
            expect(InputValueCoercer.coerceForValidator("true ", v.boolean())).toBe(true);
            expect(InputValueCoercer.coerceForValidator("  off  ", v.boolean())).toBe(false);
        });

        test("a whitespace-only string is still not a boolean token (trims to empty, returns raw)", () => {
            // Trimming forgives padding AROUND a real token; it does
            // not invent a token from nothing. `"   "` trims to the
            // empty string, which matches no token, so the raw value
            // passes through to the validator and is rejected — the
            // same outcome as the empty string.
            expect(InputValueCoercer.coerceForValidator("   ", v.boolean())).toBe("   ");
        });
    });

    describe("non-coercion validator types pass through unchanged", () => {
        // The whole point of the closed coerce-only-for-Number-and-Bool
        // contract: every other validator type accepts strings
        // natively (StringField), parses strings itself (InstantField,
        // EnumField, the temporal fields) or doesn't apply to string
        // values at all. The coercer must never touch a string handed
        // to one of those.

        test("a string passes through to a StringField unchanged", () => {
            const result = InputValueCoercer.coerceForValidator("hello", v.string());

            expect(result).toBe("hello");
        });

        test("a string passes through to an EnumField unchanged", () => {
            // Pin: enums are string-valued. If the coercer ever
            // started transforming enum input, it would break a
            // common ?status=draft style API.
            const result = InputValueCoercer.coerceForValidator("draft", v.enum(["draft", "published"]));

            expect(result).toBe("draft");
        });

        test("an ISO-8601 string passes through to an InstantField unchanged (the field's own parser handles it)", () => {
            // The temporal fields all accept strings on the wire and
            // parse them via their own `checkType` paths. The coercer
            // must stay out of their way.
            const iso = "2024-01-15T10:30:00Z";

            const result = InputValueCoercer.coerceForValidator(iso, v.instant());

            expect(result).toBe(iso);
        });

        test("a numeric string passes through to a StringField (does NOT coerce to a number)", () => {
            // Critical isolation pin: `coerceForValidator("5", v.string())`
            // must produce the string `"5"`, NOT the number `5`. The
            // validator-type-instanceof check is what gates each
            // coercion path; mixing them would corrupt every other
            // field type.
            const result = InputValueCoercer.coerceForValidator("5", v.string());

            expect(result).toBe("5");
        });

        test("a boolean-token string ('true') passes through to a StringField unchanged (the field type decides)", () => {
            // Same isolation pin in the opposite direction —
            // `"true"` is a legitimate string value when the field is
            // declared as a string, and the coercer must respect
            // that.
            const result = InputValueCoercer.coerceForValidator("true", v.string());

            expect(result).toBe("true");
        });
    });
});
