import { describe, expect, test } from "bun:test";

import { RouteName } from "@voltis/modules/Http/Routing/RouteName";
import { InvalidRouteNameError } from "@voltis/modules/Http/Routing/Errors/InvalidRouteNameError";

/**
 * `RouteName.merge(parentName, childName)` composes a route's addressable full
 * name from an accumulated group `namePrefix` and the route's own `.name(...)`.
 *
 *   merge(null,          null)    -> null      (never addressable)
 *   merge(null,          "show")  -> "show"    (root-level named route)
 *   merge("admin",       null)    -> "admin"   (prefix only, no own name)
 *   merge("admin",       "show")  -> "admin.show"
 *
 * The function is pure and deterministic — it has no error path, no Result, and
 * never throws — so the branches worth pinning are the three null short-circuits
 * versus the dot-join, and the empty-string-vs-null distinction those branches
 * turn on.
 */
describe("RouteName.merge", () => {
    describe("the four canonical compositions of (parent, child)", () => {
        test("(null, null) -> null: a route with neither a prefix nor an own name is never addressable", () => {
            expect(RouteName.merge(null, null)).toBeNull();
        });

        test("(null, 'show') -> 'show': a root-level named route keeps its own name unprefixed", () => {
            expect(RouteName.merge(null, "show")).toBe("show");
        });

        test("('admin', null) -> 'admin': a group prefix with no own name returns the prefix unchanged", () => {
            expect(RouteName.merge("admin", null)).toBe("admin");
        });

        test("('admin', 'show') -> 'admin.show': prefix and own name are joined with a single dot", () => {
            expect(RouteName.merge("admin", "show")).toBe("admin.show");
        });
    });

    describe("accumulated / chained group semantics", () => {
        test("an already-accumulated prefix joins its child by appending one dot segment", () => {
            // Mirrors how nested groups build up:
            //   merge(null, "admin")            -> "admin"
            //   merge("admin", "users")         -> "admin.users"
            //   merge("admin.users", "index")   -> "admin.users.index"
            expect(RouteName.merge("admin.users", "index")).toBe("admin.users.index");
        });

        test("folding merge across a nested group chain produces the full dotted path", () => {
            const grouped = RouteName.merge(RouteName.merge("admin", "users"), "index");
            expect(grouped).toBe("admin.users.index");
        });

        test("a null inserted mid-chain (a nameless intermediate group) is a pass-through, not a gap", () => {
            // A nameless intermediate group must not contribute a segment OR an
            // empty ".." gap: merge("admin", null) -> "admin", which then joins
            // its named child cleanly to "admin.edit".
            const afterNamelessGroup = RouteName.merge("admin", null);
            expect(afterNamelessGroup).toBe("admin");
            expect(RouteName.merge(afterNamelessGroup, "edit")).toBe("admin.edit");
        });

        test("a null prefix followed by a named child seeds the chain with no leading dot", () => {
            // The first named group in a chain has a null prefix; the result
            // must be the bare name, never ".admin".
            const seeded = RouteName.merge(null, "admin");
            expect(seeded).toBe("admin");
            expect(RouteName.merge(seeded, "users")).toBe("admin.users");
        });
    });

    describe("empty string is a value, distinct from null", () => {
        test("an empty-string child is NOT treated as null — it joins, producing a trailing dot", () => {
            // "" !== null, so the null short-circuit must not fire. The join
            // branch runs and yields a real (if degenerate) "admin." segment.
            // This pins the branch on `=== null`, not on falsiness.
            expect(RouteName.merge("admin", "")).toBe("admin.");
        });

        test("an empty-string parent is NOT treated as null — it joins, producing a leading dot", () => {
            expect(RouteName.merge("", "show")).toBe(".show");
        });

        test("both sides empty join to a lone dot rather than collapsing to null or empty", () => {
            expect(RouteName.merge("", "")).toBe(".");
        });

        test("an empty-string parent with a null child returns the empty string, not null", () => {
            // The parent === null check fails on "", so it falls through to the
            // child === null check and returns the (empty) parent verbatim.
            const merged = RouteName.merge("", null);
            expect(merged).toBe("");
            expect(merged).not.toBeNull();
        });

        test("a null parent with an empty-string child returns the empty string verbatim", () => {
            const merged = RouteName.merge(null, "");
            expect(merged).toBe("");
            expect(merged).not.toBeNull();
        });
    });

    describe("names that already contain dots are passed through, never re-parsed", () => {
        test("a dotted child is appended as-is, yielding a deeper-looking dotted name", () => {
            // merge does not interpret dots; "users.index" is opaque to it.
            expect(RouteName.merge("admin", "users.index")).toBe("admin.users.index");
        });

        test("a dotted parent is preserved exactly when the child is null", () => {
            expect(RouteName.merge("admin.users", null)).toBe("admin.users");
        });

        test("a dotted parent returned for a null child is the same string, untouched", () => {
            expect(RouteName.merge("a.b.c.d", null)).toBe("a.b.c.d");
        });

        test("consecutive dots survive the join verbatim — merge does not normalise OR reject them", () => {
            // merge is a pure join on the per-request resolve path: it neither
            // collapses ".." nor validates, so degenerate dotting passes through.
            // Rejecting a malformed name is a separate registration-time concern,
            // owned by RouteName.assertValid (see below) and the route builder —
            // so in practice a name like this is refused where it is declared and
            // never reaches merge. This test pins merge's purity, not its acceptance.
            expect(RouteName.merge("admin..", "show")).toBe("admin...show");
        });
    });

    describe("arbitrary string inputs — merge composes any strings and never validates (that is assertValid's job)", () => {
        test("whitespace-only strings are composed verbatim — merge does not treat them as empty or reject them", () => {
            expect(RouteName.merge(" ", "show")).toBe(" .show");
            expect(RouteName.merge("admin", "   ")).toBe("admin.   ");
        });

        test("names with internal whitespace are preserved exactly", () => {
            expect(RouteName.merge("admin panel", "edit user")).toBe("admin panel.edit user");
        });

        test("names with hyphens, underscores, and digits join verbatim", () => {
            expect(RouteName.merge("api-v2_routes", "user_42")).toBe("api-v2_routes.user_42");
        });

        test("names containing URL-significant characters are not encoded or escaped", () => {
            // merge is a name composer, not a URL builder — it must leave
            // slashes, query/fragment markers, and percent signs untouched.
            expect(RouteName.merge("a/b", "c?d=e#f")).toBe("a/b.c?d=e#f");
            expect(RouteName.merge("100%", "done")).toBe("100%.done");
        });
    });

    describe("string type-domain hazards survive the join unchanged", () => {
        test("emoji (a surrogate pair) joins without being split or mangled", () => {
            // "🙂".length === 2 (a surrogate pair), but merge does no length-aware
            // slicing — the pair must round-trip intact through the join.
            const child = "🙂";
            expect(child.length).toBe(2);

            const merged = RouteName.merge("admin", child);
            expect(merged).toBe("admin.🙂");
            // Pin that the astral code point survived as an intact pair.
            expect(merged?.codePointAt(6)).toBe(0x1f642);
        });

        test("a decomposed combining mark is not normalised during the join", () => {
            // "e" + U+0301 (combining acute) must NOT be folded to precomposed
            // "é" (U+00E9): merge applies no Unicode normalisation.
            const decomposed = "é"; // "é" as base + combining mark
            expect(decomposed.length).toBe(2);
            expect(decomposed.normalize("NFC").length).toBe(1);

            const merged = RouteName.merge("caf", decomposed);
            expect(merged).toBe("caf.é");
            expect(merged?.length).toBe(6); // "caf" (3) + "." (1) + "é" (2)
        });

        test("a NUL byte embedded in a name is preserved, not used as a terminator", () => {
            // Written as an escape to keep this file plain-text; \x00 is a single
            // U+0000 code unit at runtime.
            const child = "a\x00b";
            expect(child.length).toBe(3);
            expect(child.charCodeAt(1)).toBe(0);

            const merged = RouteName.merge("admin", child);
            expect(merged).toBe("admin.a\x00b");
            expect(merged?.charCodeAt(7)).toBe(0); // the NUL still sits inside the joined string
        });

        test("a DEL control byte embedded in a name is preserved verbatim", () => {
            const parent = "a\x7Fb";
            expect(parent.charCodeAt(1)).toBe(0x7f);

            const merged = RouteName.merge(parent, "show");
            expect(merged).toBe("a\x7Fb.show");
            expect(merged?.charCodeAt(1)).toBe(0x7f);
        });

        test("a very long accumulated prefix joins without truncation", () => {
            // Guards against any hidden length cap in the composition.
            const longPrefix = "segment".repeat(2000); // 14,000 chars
            const merged = RouteName.merge(longPrefix, "tail");

            expect(merged).toBe(`${longPrefix}.tail`);
            expect(merged?.length).toBe(longPrefix.length + ".tail".length);
        });
    });

    describe("purity and determinism", () => {
        test("repeated calls with identical inputs return an identical string", () => {
            const first = RouteName.merge("admin.users", "index");
            const second = RouteName.merge("admin.users", "index");

            expect(first).toBe(second);
            expect(first).toBe("admin.users.index");
        });

        test("the dot is the only separator inserted — exactly one per join", () => {
            // A single join must add precisely one '.' and nothing else.
            const merged = RouteName.merge("a", "b") ?? "";
            const dotCount = merged.split("").filter((character) => character === ".").length;
            expect(dotCount).toBe(1);
            expect(merged).toBe("a.b");
        });
    });
});

/**
 * `RouteName.assertValid(name)` is the registration-time gate that rejects a
 * malformed route name. A valid name is one or more dot-separated segments, each
 * matching `[A-Za-z0-9_-]+` — so it rejects both bad STRUCTURE (an empty string,
 * or a leading / trailing / consecutive dot) AND any character outside that set
 * (spaces, other punctuation, emoji, control bytes). Route names are
 * developer-controlled lookup keys, so they are constrained to a clean charset
 * rather than allowed to be free text. The route builder and group `name` option
 * call it so a bad name fails loud at boot.
 */
describe("RouteName.assertValid", () => {
    describe("well-formed names pass without throwing", () => {
        test("a single-segment name is valid", () => {
            expect(() => RouteName.assertValid("dashboard")).not.toThrow();
        });

        test("a multi-segment dotted name is valid", () => {
            expect(() => RouteName.assertValid("admin.users.index")).not.toThrow();
        });

        test("hyphens, underscores, and digits within segments are accepted — the full [A-Za-z0-9_-] charset", () => {
            expect(() => RouteName.assertValid("api-v2_routes.user_42")).not.toThrow();
            expect(() => RouteName.assertValid("UPPER.lower.Mixed_Case-9")).not.toThrow();
        });
    });

    describe("malformed names throw InvalidRouteNameError (the name-validation path, pinned)", () => {
        function expectRejected(name: string): InvalidRouteNameError {
            let caught: unknown;

            try
            {
                RouteName.assertValid(name);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(InvalidRouteNameError);
            return caught as InvalidRouteNameError;
        }

        test("the empty string is rejected and the error carries the offending name + code", () => {
            const error = expectRejected("");
            expect(error.routeName).toBe("");
            expect(error.code).toBe("invalid-route-name");
        });

        test("a leading dot (empty first segment) is rejected", () => {
            expect(expectRejected(".show").routeName).toBe(".show");
        });

        test("a trailing dot (empty last segment) is rejected — the 'admin.' group-prefix habit", () => {
            expect(expectRejected("admin.").routeName).toBe("admin.");
        });

        test("consecutive dots (an empty interior segment) are rejected", () => {
            expect(expectRejected("admin..show").routeName).toBe("admin..show");
        });

        test("a lone dot (two empty segments) is rejected", () => {
            expect(expectRejected(".").routeName).toBe(".");
        });

        test("a space in a segment is rejected — names are a clean charset, not free text", () => {
            expect(expectRejected("admin panel.edit").routeName).toBe("admin panel.edit");
        });

        test("an emoji (surrogate pair) segment is rejected — it is outside [A-Za-z0-9_-]", () => {
            expect("🙂".length).toBe(2);
            expect(expectRejected("reports.🙂.export").routeName).toBe("reports.🙂.export");
        });

        test("a control byte (DEL) in a segment is rejected (written as the \\x7F escape)", () => {
            // "users.a\x7Fb" — DEL at index 7; the escape keeps this file plain-text.
            const nameWithDel = "users.a\x7Fb";
            expect(nameWithDel.charCodeAt(7)).toBe(0x7F);
            expect(() => RouteName.assertValid(nameWithDel)).toThrow(InvalidRouteNameError);
        });

        test("punctuation other than the dot separator (/, @, !, :) is rejected", () => {
            expect(() => RouteName.assertValid("users/show")).toThrow(InvalidRouteNameError);
            expect(() => RouteName.assertValid("users@show")).toThrow(InvalidRouteNameError);
            expect(() => RouteName.assertValid("users.show!")).toThrow(InvalidRouteNameError);
            expect(() => RouteName.assertValid("users:show")).toThrow(InvalidRouteNameError);
        });

        test("the error message names the offending value AND states the allowed charset for diagnosis", () => {
            const error = expectRejected("a..b");
            expect(error.message).toContain("a..b");
            expect(error.message).toContain("[A-Za-z0-9_-]");
        });
    });
});
