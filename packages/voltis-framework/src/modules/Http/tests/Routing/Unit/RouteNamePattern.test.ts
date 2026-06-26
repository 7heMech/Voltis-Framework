import { describe, expect, test } from "bun:test";

import { RouteNamePattern } from "@voltis/modules/Http/Routing/RouteNamePattern";

/**
 * Unit tests for the static glob matcher behind `request.routeIs(...)`.
 *
 * `RouteNamePattern.matches(pattern, routeName)`:
 *   - `*` is a wildcard for any sequence of characters (the `.` separator
 *     included),
 *   - every other character is literal — crucially the `.` in `users.show`
 *     is a literal dot, NOT regex "any character",
 *   - the match is anchored to the whole route name (no substring matches).
 *
 * These tests exercise the matcher directly. The request-level delegation
 * (`request.routeIs(...)` / `HttpRequest`) is intentionally out of scope here.
 */
describe("RouteNamePattern.matches", () => {
    describe("exact matching (patterns with no wildcard)", () => {
        test("a wildcard-free pattern is an exact, whole-name comparison", () => {
            expect(RouteNamePattern.matches("users.index", "users.index")).toBe(true);
        });

        test("an exact pattern rejects a different route name", () => {
            expect(RouteNamePattern.matches("users.index", "users.show")).toBe(false);
        });

        test("matching is anchored — an exact pattern is not a substring match", () => {
            // The route name extends past / before the pattern; anchoring with
            // ^...$ means neither a trailing nor a leading extension matches.
            expect(RouteNamePattern.matches("users.index", "users.index.json")).toBe(false);
            expect(RouteNamePattern.matches("users.index", "admin.users.index")).toBe(false);
        });

        test("matching is case-sensitive, consistent with route-name identity", () => {
            expect(RouteNamePattern.matches("users.index", "Users.Index")).toBe(false);
        });
    });

    describe("prefix wildcards ('users.*')", () => {
        test("'users.*' matches sibling route names under the same prefix", () => {
            expect(RouteNamePattern.matches("users.*", "users.index")).toBe(true);
            expect(RouteNamePattern.matches("users.*", "users.show")).toBe(true);
        });

        test("'users.*' spans the dot separator, matching deeper nested names", () => {
            // `*` matches any sequence INCLUDING `.`, so it is not segment-bounded
            // the way URL PathPattern wildcards are.
            expect(RouteNamePattern.matches("users.*", "users.posts.show")).toBe(true);
        });

        test("'users.*' does not match a name that merely starts with the same letters", () => {
            // The literal `.` after `users` must be present — `usersfoo` has no dot.
            expect(RouteNamePattern.matches("users.*", "usersfoo")).toBe(false);
        });

        test("'users.*' requires at least the prefix and the dot, not just 'users'", () => {
            expect(RouteNamePattern.matches("users.*", "users")).toBe(false);
        });
    });

    describe("suffix wildcards ('*.destroy')", () => {
        test("'*.destroy' matches any resource whose action is destroy", () => {
            expect(RouteNamePattern.matches("*.destroy", "posts.destroy")).toBe(true);
            expect(RouteNamePattern.matches("*.destroy", "users.destroy")).toBe(true);
        });

        test("'*.destroy' spans dots, matching deeply nested destroy actions", () => {
            expect(RouteNamePattern.matches("*.destroy", "admin.posts.destroy")).toBe(true);
        });

        test("'*.destroy' rejects a different trailing action", () => {
            expect(RouteNamePattern.matches("*.destroy", "posts.update")).toBe(false);
        });
    });

    describe("middle and multiple wildcards", () => {
        test("a wildcard in the middle matches across the variable portion", () => {
            expect(RouteNamePattern.matches("admin.*.index", "admin.users.index")).toBe(true);
            expect(RouteNamePattern.matches("admin.*.index", "admin.posts.comments.index")).toBe(true);
        });

        test("a middle wildcard still requires both literal anchors to be present", () => {
            expect(RouteNamePattern.matches("admin.*.index", "admin.users.show")).toBe(false);
            expect(RouteNamePattern.matches("admin.*.index", "users.index")).toBe(false);
        });

        test("multiple wildcards each expand independently", () => {
            expect(RouteNamePattern.matches("*.users.*", "admin.users.index")).toBe(true);
            expect(RouteNamePattern.matches("*.users.*", "v1.users.show")).toBe(true);
        });

        test("a wildcard matches the empty sequence between literals", () => {
            // `*` is `.*`, which matches zero characters too, so `a..b` (an empty
            // middle) is matched by `a.*.b`.
            expect(RouteNamePattern.matches("a.*.b", "a..b")).toBe(true);
        });
    });

    describe("the match-all pattern ('*')", () => {
        test("'*' matches every route name", () => {
            expect(RouteNamePattern.matches("*", "users.index")).toBe(true);
            expect(RouteNamePattern.matches("*", "a")).toBe(true);
            expect(RouteNamePattern.matches("*", "admin.posts.comments.destroy")).toBe(true);
        });

        test("'*' matches the empty route name (since '.*' matches zero characters)", () => {
            expect(RouteNamePattern.matches("*", "")).toBe(true);
        });
    });

    describe("Regression: the '.' in a pattern is a LITERAL, not regex any-character", () => {
        test("'users.show' does NOT match 'usersXshow' — the dot is escaped to match only a literal '.'", () => {
            // The bug class this pins: compiling the glob without escaping the
            // dot would yield /^users.show$/, where `.` matches ANY character,
            // so 'usersXshow' would falsely match. The matcher must escape the
            // dot to /^users\.show$/ so only a literal '.' matches.
            expect(RouteNamePattern.matches("users.show", "usersXshow")).toBe(false);
        });

        test("'users.show' matches the literal-dot name it is meant to match", () => {
            // The positive companion to the regression above: escaping the dot
            // must not break the legitimate literal match.
            expect(RouteNamePattern.matches("users.show", "users.show")).toBe(true);
        });

        test("a dot does not match a newline either — full literal-dot semantics", () => {
            // JS regex `.` does not match `\n` by default, but it DOES match any
            // other single character; a correctly escaped dot matches neither.
            expect(RouteNamePattern.matches("a.b", "a\nb")).toBe(false);
            expect(RouteNamePattern.matches("a.b", "a.b")).toBe(true);
        });
    });

    describe("Regression: regex-special characters in the pattern are escaped and matched literally", () => {
        test("parentheses in a pattern do not blow up and match verbatim", () => {
            // Unescaped, '(' opens an unterminated regex group and throws on
            // compile; escaped, it must match a literal '(' in the name.
            expect(RouteNamePattern.matches("users.(show)", "users.(show)")).toBe(true);
            expect(RouteNamePattern.matches("users.(show)", "users.show")).toBe(false);
        });

        test("a '+' quantifier character is treated as a literal plus, not 'one or more'", () => {
            // If '+' leaked through as a quantifier, 'a+' would match 'a', 'aa',
            // etc. As a literal it matches only the name containing a real '+'.
            expect(RouteNamePattern.matches("a+", "a+")).toBe(true);
            expect(RouteNamePattern.matches("a+", "a")).toBe(false);
            expect(RouteNamePattern.matches("a+", "aaa")).toBe(false);
        });

        test("anchors, classes, alternation and escapes in the pattern are all literal", () => {
            // A cocktail of regex metacharacters: each must be matched verbatim.
            expect(RouteNamePattern.matches("^a$", "^a$")).toBe(true);
            expect(RouteNamePattern.matches("a|b", "a|b")).toBe(true);
            expect(RouteNamePattern.matches("a|b", "a")).toBe(false);
            expect(RouteNamePattern.matches("[abc]", "[abc]")).toBe(true);
            expect(RouteNamePattern.matches("[abc]", "a")).toBe(false);
            expect(RouteNamePattern.matches("a\\b", "a\\b")).toBe(true);
            expect(RouteNamePattern.matches("a{2}", "a{2}")).toBe(true);
            expect(RouteNamePattern.matches("a?", "a?")).toBe(true);
        });

        test("a '*' surrounded by regex specials still wildcards while the specials stay literal", () => {
            // '(*)': the literal parens are escaped, the inner '*' wildcards.
            expect(RouteNamePattern.matches("(*)", "(anything)")).toBe(true);
            expect(RouteNamePattern.matches("(*)", "()")).toBe(true);
            expect(RouteNamePattern.matches("(*)", "anything")).toBe(false);
        });
    });

    describe("empty inputs", () => {
        test("an empty pattern matches only the empty route name", () => {
            expect(RouteNamePattern.matches("", "")).toBe(true);
            expect(RouteNamePattern.matches("", "users.index")).toBe(false);
        });

        test("a non-empty exact pattern never matches the empty route name", () => {
            expect(RouteNamePattern.matches("users.index", "")).toBe(false);
        });
    });

    describe("no-match base cases", () => {
        test("unrelated names do not match an exact pattern", () => {
            expect(RouteNamePattern.matches("users.index", "posts.index")).toBe(false);
        });

        test("a prefix pattern rejects names under a different prefix", () => {
            expect(RouteNamePattern.matches("users.*", "posts.index")).toBe(false);
        });

        test("a suffix pattern rejects names with a different action", () => {
            expect(RouteNamePattern.matches("*.create", "users.store")).toBe(false);
        });
    });

    describe("type-domain edge cases (Unicode, control chars, length)", () => {
        test("emoji and surrogate pairs are matched literally by a wildcard", () => {
            // "🙂" is a surrogate pair: "🙂".length === 2. A `*` wildcard works
            // on raw UTF-16 code units, but a whole-name match must still treat
            // the emoji as part of the literal name. The emoji is written as a
            // \u{...} escape so this source stays plain-text.
            const smile = "\u{1F642}";   // 🙂
            const upsideDown = "\u{1F643}"; // 🙃
            expect(smile.length).toBe(2);
            expect(RouteNamePattern.matches("users.*", `users.${smile}`)).toBe(true);
            expect(RouteNamePattern.matches(`users.${smile}`, `users.${smile}`)).toBe(true);
            expect(RouteNamePattern.matches(`users.${smile}`, `users.${upsideDown}`)).toBe(false);
        });

        test("a combining-mark name only matches a byte-identical pattern (no normalisation)", () => {
            // Precomposed "é" (U+00E9) vs decomposed "e" + combining acute
            // (U+0065 U+0301) are visually equal but are distinct code-unit
            // sequences. Written as escapes so both forms stay byte-stable in
            // source. The matcher does no Unicode normalisation, so the two
            // forms must not match each other.
            const precomposed = "café.show";       // é as one code unit
            const decomposed = "café.show";        // e + combining acute
            expect(precomposed).not.toBe(decomposed);
            expect(precomposed.length).toBe(9);            // 1 code unit for é
            expect(decomposed.length).toBe(10);            // 2 code units: e + combining mark
            expect(RouteNamePattern.matches(precomposed, precomposed)).toBe(true);
            expect(RouteNamePattern.matches(precomposed, decomposed)).toBe(false);
        });

        test("control characters in a name are matched literally, not interpreted", () => {
            // NUL (U+0000) written as an escape to keep this file plain-text.
            const nameWithNul = "a\x00b";
            expect(nameWithNul.charCodeAt(1)).toBe(0);
            expect(RouteNamePattern.matches("a\x00b", nameWithNul)).toBe(true);
            expect(RouteNamePattern.matches("a\x00b", "ab")).toBe(false);
        });

        test("a very long route name is matched by a prefix wildcard without error", () => {
            const longTail = "x".repeat(10_000);
            const longName = `users.${longTail}`;
            expect(RouteNamePattern.matches("users.*", longName)).toBe(true);
            expect(RouteNamePattern.matches("users.index", longName)).toBe(false);
        });

        test("whitespace inside a route name is significant (no trimming)", () => {
            expect(RouteNamePattern.matches("users.index", " users.index")).toBe(false);
            expect(RouteNamePattern.matches("users.index", "users.index ")).toBe(false);
            expect(RouteNamePattern.matches(" users.index ", " users.index ")).toBe(true);
        });
    });
});
