import { describe, expect, test } from "bun:test";

import { formatMessage, humaniseAttribute } from "@voltis/modules/Validation/Helpers/messageFormatter";
import { findCustomMessage, matchesWildcardPattern } from "@voltis/modules/Validation/Helpers/wildcardMatcher";
import { describeComparand, resolveRefOrValue, walkPath } from "@voltis/modules/Validation/Helpers/resolveRefOrValue";
import { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";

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

    test("renders primitives via String() coercion", () => {
        expect(describeComparand(42)).toBe("42");
        expect(describeComparand("hello")).toBe("hello");
        expect(describeComparand(true)).toBe("true");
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
