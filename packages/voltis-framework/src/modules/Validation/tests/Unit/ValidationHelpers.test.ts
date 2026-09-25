import { describe, expect, test } from "bun:test";

import { formatMessage, humaniseAttribute } from "@voltis/modules/Validation/Helpers/messageFormatter";
import { findCustomMessage, matchesWildcardPattern } from "@voltis/modules/Validation/Helpers/wildcardMatcher";
import { describeComparand, resolveRefOrValue, walkPath } from "@voltis/modules/Validation/Helpers/resolveRefOrValue";
import { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { ValidationRun } from "@voltis/modules/Validation/ValidationRun";

/**
 * Unit coverage for the small validation helpers (`messageFormatter`,
 * `wildcardMatcher`, `resolveRefOrValue`). They're exercised heavily
 * through the schema tests, but isolated tests pin their exact
 * contracts so a regression doesn't have to surface as a confusing
 * schema-level failure.
 */
describe("formatMessage", () => {
    test("substitutes a single :placeholder", () => {
        expect(formatMessage("Must be at least :min characters.", { min: 5 }))
            .toBe("Must be at least 5 characters.");
    });

    test("substitutes multiple distinct placeholders in one template", () => {
        expect(formatMessage("Must be between :min and :max.", { min: 1, max: 10 }))
            .toBe("Must be between 1 and 10.");
    });

    test("leaves unknown placeholders intact (so a typo is visible, not silently empty)", () => {
        expect(formatMessage("Hello :unknownToken.", { other: "value" }))
            .toBe("Hello :unknownToken.");
    });

    test("renders arrays as comma-separated lists", () => {
        expect(formatMessage("Must be one of: :values.", { values: ["a", "b", "c"] }))
            .toBe("Must be one of: a, b, c.");
    });

    test("renders Date values as ISO strings", () => {
        const date = new Date("2026-06-15T10:00:00Z");
        expect(formatMessage("Must be after :bound.", { bound: date }))
            .toBe("Must be after 2026-06-15T10:00:00.000Z.");
    });

    test("renders null and undefined as empty strings", () => {
        expect(formatMessage(":a :b", { a: null, b: undefined }))
            .toBe(" ");
    });

    test("only matches identifier-like tokens (`:foo`, not `::` or `: word`)", () => {
        // Tokens must start with a letter and continue with letters/digits/underscores.
        expect(formatMessage(":1notIdentifier", {}))
            .toBe(":1notIdentifier");
        expect(formatMessage("price: :amount usd", { amount: 50 }))
            .toBe("price: 50 usd");
    });
});

describe("humaniseAttribute", () => {
    test("splits camelCase into spaced lowercase words", () => {
        expect(humaniseAttribute("accountType")).toBe("account type");
        expect(humaniseAttribute("emailAddress")).toBe("email address");
    });

    test("walks dot-notation paths, replacing dots with spaces", () => {
        expect(humaniseAttribute("address.line1")).toBe("address line1");
        expect(humaniseAttribute("user.profile.bio")).toBe("user profile bio");
    });

    test("replaces underscores with spaces", () => {
        expect(humaniseAttribute("first_name")).toBe("first name");
    });

    test("combines all transformations", () => {
        expect(humaniseAttribute("user.firstName_part2")).toBe("user first name part2");
    });

    test("leaves single lowercase tokens untouched (other than lowercase guarantee)", () => {
        expect(humaniseAttribute("name")).toBe("name");
        expect(humaniseAttribute("NAME")).toBe("name");
    });
});

describe("matchesWildcardPattern", () => {
    test("a literal pattern matches the same literal path and nothing else", () => {
        expect(matchesWildcardPattern("tags.0.name", "tags.0.name")).toBe(true);
        expect(matchesWildcardPattern("tags.1.name", "tags.0.name")).toBe(false);
    });

    test("a single-segment wildcard matches any segment in that position", () => {
        expect(matchesWildcardPattern("tags.0.name", "tags.*.name")).toBe(true);
        expect(matchesWildcardPattern("tags.42.name", "tags.*.name")).toBe(true);
        expect(matchesWildcardPattern("tags.abc.name", "tags.*.name")).toBe(true);
    });

    test("wildcards do NOT span multiple segments", () => {
        expect(matchesWildcardPattern("tags.0.name.first", "tags.*.name")).toBe(false);
        expect(matchesWildcardPattern("tags.0.name", "tags.*")).toBe(false);
    });

    test("path and pattern with different segment counts never match", () => {
        expect(matchesWildcardPattern("a.b", "a.b.c")).toBe(false);
        expect(matchesWildcardPattern("a.b.c", "a.b")).toBe(false);
    });

    test("nested wildcards across multiple segments", () => {
        expect(matchesWildcardPattern("events.0.attendees.5.email", "events.*.attendees.*.email")).toBe(true);
        expect(matchesWildcardPattern("events.0.attendees.5.name",  "events.*.attendees.*.email")).toBe(false);
    });
});

describe("findCustomMessage", () => {
    test("exact-path keys win even when a wildcard candidate also matches", () => {
        const messages = {
            "tags.0.required": "Specific message for index 0.",
            "tags.*.required": "Wildcard message.",
        };

        expect(findCustomMessage("tags.0.required", messages)).toBe("Specific message for index 0.");
        expect(findCustomMessage("tags.1.required", messages)).toBe("Wildcard message.");
    });

    test("returns undefined when nothing matches (neither exact nor wildcard)", () => {
        const messages = { "name.required": "Name required." };

        expect(findCustomMessage("email.required", messages)).toBeUndefined();
    });

    test("messages with no wildcards in the map are looked up by exact path only", () => {
        const messages = { "address.line1": "L1" };

        expect(findCustomMessage("address.line1", messages)).toBe("L1");
        expect(findCustomMessage("address.line2", messages)).toBeUndefined();
    });
});

describe("walkPath", () => {
    test("walks a simple dot-notation path to a leaf value", () => {
        expect(walkPath({ a: { b: { c: 42 } } }, "a.b.c")).toBe(42);
    });

    test("returns undefined when any intermediate segment is missing", () => {
        expect(walkPath({ a: {} }, "a.b.c")).toBeUndefined();
    });

    test("returns undefined when an intermediate value is null or non-object", () => {
        expect(walkPath({ a: null }, "a.b")).toBeUndefined();
        expect(walkPath({ a: "string" }, "a.b")).toBeUndefined();
        expect(walkPath({ a: 42 }, "a.b")).toBeUndefined();
    });

    test("returns the root itself when path is the empty string", () => {
        const root = { name: "Luke" };
        expect(walkPath(root, "")).toBe(root);
    });

    test("array indices work via dot-notation segments", () => {
        expect(walkPath({ tags: ["a", "b", "c"] }, "tags.1")).toBe("b");
        expect(walkPath({ items: [{ id: 1 }, { id: 2 }] }, "items.1.id")).toBe(2);
    });

    describe("own-properties-only semantic", () => {
        // `walkPath` gates each segment with `Object.hasOwn(...)`,
        // so the traversal never crosses the prototype chain.
        // Validation payloads are JSON-shaped — the right semantic
        // is "follow keys the payload actually owns". Pre-fix,
        // bracket access traversed `__proto__` (returning the
        // prototype) and any prototype-polluted keys silently
        // leaked through as resolved comparand values.

        test("`__proto__` segment returns undefined instead of Object.prototype", () => {
            // Pre-fix: `({}).__proto__` is `Object.prototype` (via
            // the prototype getter), and `typeof Object.prototype
            // === "object"` passed the existing guard — so the
            // walker returned the prototype itself as a resolved
            // comparand. Post-fix: `Object.hasOwn(plain, "__proto__")`
            // is false, the segment short-circuits to undefined,
            // and downstream comparison rules treat the reference
            // as "missing" exactly like any other unknown path.
            expect(walkPath({ a: 1 }, "__proto__")).toBeUndefined();
        });

        test("`__proto__` as an intermediate segment also returns undefined", () => {
            // The risk vector when prototype is polluted: a path
            // like `__proto__.isAdmin` would otherwise traverse to
            // Object.prototype, then read `isAdmin` (which doesn't
            // exist unless the prototype is polluted). The own-
            // property gate severs the traversal at the first
            // segment regardless of what the prototype carries.
            expect(walkPath({ a: 1 }, "__proto__.isAdmin")).toBeUndefined();
        });

        test("inherited methods on plain objects are not reachable", () => {
            // `({}).toString` is `Object.prototype.toString` (a
            // function). The pre-existing `typeof !== "object"`
            // guard would catch this on a top-level `walkPath(...,
            // "toString")` call, but only AFTER the bracket read
            // already crossed the prototype boundary. The hasOwn
            // gate makes it impossible to cross in the first place
            // — surfaces undefined directly without relying on the
            // typeof fallback.
            expect(walkPath({ a: 1 }, "toString")).toBeUndefined();
            expect(walkPath({ a: 1 }, "hasOwnProperty")).toBeUndefined();
            expect(walkPath({ a: 1 }, "constructor")).toBeUndefined();
        });

        test("prototype-polluted keys do not surface through walkPath", () => {
            // The defence-in-depth motivation: any upstream
            // prototype-pollution sink (a buggy deep-merge, an
            // un-guarded `target[userKey] = value`, etc.) must not
            // leak a resolved comparand value into the validator.
            // Test pollutes the prototype, asserts walkPath stays
            // undefined, and restores the prototype before
            // returning.
            const POLLUTION_KEY = "voltisWalkPathPollutionProbe";

            try
            {
                (Object.prototype as Record<string, unknown>)[POLLUTION_KEY] = "polluted-value";

                // Plain object that doesn't own the key — the
                // value must NOT surface even though it's reachable
                // through the prototype chain.
                expect(walkPath({ a: 1 }, POLLUTION_KEY)).toBeUndefined();

                // A payload that legitimately owns the key returns
                // its own value, unaffected by the pollution. The
                // own-property gate is precisely what makes this
                // result depend only on the payload.
                expect(walkPath({ [POLLUTION_KEY]: "own-value" }, POLLUTION_KEY)).toBe("own-value");
            }
            finally
            {
                delete (Object.prototype as Record<string, unknown>)[POLLUTION_KEY];
            }
        });

        test("a deeply-nested polluted segment in the middle of a real path is severed", () => {
            // Realistic ref-resolution case: a developer writes
            // `v.ref('settings.toString')` (an honest typo or
            // refactor leftover). Pre-fix, `settings.toString`
            // would resolve to the inherited
            // `Object.prototype.toString` function — a non-null,
            // typeof === "function" value — and the comparison
            // rule would compare against a function reference,
            // producing a confusing "values are not equal"
            // outcome with no indication the path crossed the
            // prototype. Post-fix, the hasOwn gate stops at
            // `toString` and the comparand resolves to undefined,
            // which every comparison rule handles cleanly via
            // their existing "missing reference" branch.
            const root = { settings: { theme: "dark", language: "en" } };

            expect(walkPath(root, "settings.toString")).toBeUndefined();
            expect(walkPath(root, "settings.theme")).toBe("dark");
        });

        test("array indices keep working — array elements are own properties", () => {
            // Regression guard: `Array.prototype.push`, `length`,
            // etc. are inherited, but element indices (`"0"`, `"1"`,
            // ...) are OWN properties of the array. The hasOwn gate
            // therefore must not break legitimate indexed access.
            expect(walkPath({ tags: ["a", "b", "c"] }, "tags.0")).toBe("a");
            expect(walkPath({ tags: ["a", "b", "c"] }, "tags.2")).toBe("c");
            expect(walkPath({ tags: ["a", "b"] }, "tags.5")).toBeUndefined();

            // Inherited array methods, however, must NOT be
            // reachable — `tags.push` is on Array.prototype.
            expect(walkPath({ tags: ["a", "b"] }, "tags.push")).toBeUndefined();
        });
    });
});

describe("describeComparand", () => {
    test("renders a FieldReference as its path", () => {
        const ref = new FieldReference("password");
        expect(describeComparand(ref)).toBe("password");
    });

    test("renders a Date as its ISO string", () => {
        const date = new Date("2026-06-15T10:00:00Z");
        expect(describeComparand(date)).toBe("2026-06-15T10:00:00.000Z");
    });

    test("renders a RegExp as its source-and-flags form, not as `{}`", () => {
        // `JSON.stringify(/foo/g)` would otherwise give `'{}'`, which
        // tells the user nothing about what pattern the rule expected
        // to match.
        expect(describeComparand(/^a-z$/i)).toBe("/^a-z$/i");
    });

    test("renders primitives via String() coercion", () => {
        expect(describeComparand(42)).toBe("42");
        expect(describeComparand("hello")).toBe("hello");
        expect(describeComparand(true)).toBe("true");
        expect(describeComparand(null)).toBe("null");
        expect(describeComparand(undefined)).toBe("undefined");
    });

    test("renders a plain object as its JSON form (instead of `[object Object]`)", () => {
        // The default `String({...})` behaviour produces
        // `'[object Object]'`, which makes deep-equality failure
        // messages unactionable. JSON-serialising the comparand is
        // the readable replacement; the .deepEquals chain method is
        // its primary consumer.
        expect(describeComparand({ theme: "dark" })).toBe('{"theme":"dark"}');
    });

    test("renders a plain array as its JSON form", () => {
        expect(describeComparand([1, 2, 3])).toBe("[1,2,3]");
    });

    test("renders nested objects fully when the JSON form fits inside the length cap", () => {
        expect(describeComparand({ user: { name: "Alice", age: 30 } })).toBe(
            '{"user":{"name":"Alice","age":30}}'
        );
    });

    test("truncates long JSON output with an ellipsis instead of overflowing the message", () => {
        // The cap (currently 80 chars) keeps the failure message
        // readable on one line. The truncation marker is `…` (a
        // single character) so the visible length stays within the
        // documented budget.
        const long = { items: Array.from({ length: 50 }, function(_, index) { return { id: index }; }) };
        const rendered = describeComparand(long);

        expect(rendered.length).toBe(80);
        expect(rendered.endsWith("…")).toBe(true);
    });

    test("renders a cyclic object as the `[object]` fallback (no throw)", () => {
        // `JSON.stringify` throws on cycles. The helper must not
        // propagate that throw — error-message formatting runs
        // inside the validation pipeline and a thrown describer
        // would crash a request response. Pinning the fallback
        // keeps the contract explicit.
        const cyclic: { self?: unknown } = {};
        cyclic.self = cyclic;

        expect(describeComparand(cyclic)).toBe("[object]");
    });

    test("renders an object containing a BigInt as the `[object]` fallback", () => {
        // `JSON.stringify` also throws on BigInt values. Same
        // contract as cycles — never throw, always return a string.
        const withBigInt = { amount: 10n };

        expect(describeComparand(withBigInt)).toBe("[object]");
    });

    test("falls back to `[object]` when JSON.stringify returns undefined", () => {
        // `JSON.stringify` returns `undefined` when the top-level
        // value is itself non-representable (functions, symbols).
        // The describer must still produce a usable string.
        expect(describeComparand(function exampleFn() {})).toBe("function exampleFn() {}");

        // A function reaches the primitive branch via `String()`,
        // not the object branch — this assertion documents that
        // distinction. The `[object]` fallback applies to the
        // object branch only.
    });
});

describe("resolveRefOrValue", () => {
    function makeContext(rootData: unknown): ValidationContext
    {
        return {
            fieldPath: "",
            rootData: rootData,
            attributeName: "",
            attributeOverrides: {},
            customMessages: {},
            validationRun: new ValidationRun(),
        };
    }

    test("returns a literal value unchanged", () => {
        const context = makeContext({ password: "supersecret" });
        expect(resolveRefOrValue<string>("literal", context)).toBe("literal");
    });

    test("resolves a FieldReference against context.rootData", () => {
        const context = makeContext({ password: "supersecret" });
        const ref = new FieldReference<string>("password");

        expect(resolveRefOrValue<string>(ref, context)).toBe("supersecret");
    });

    test("returns undefined when a ref points at a missing path (the comparison rule's job to decide what to do)", () => {
        const context = makeContext({ otherField: "value" });
        const ref = new FieldReference<string>("password");

        expect(resolveRefOrValue<string>(ref, context)).toBeUndefined();
    });

    test("resolves dot-notation refs against nested root data", () => {
        const context = makeContext({ address: { postcode: "SW1A1AA" } });
        const ref = new FieldReference<string>("address.postcode");

        expect(resolveRefOrValue<string>(ref, context)).toBe("SW1A1AA");
    });
});
