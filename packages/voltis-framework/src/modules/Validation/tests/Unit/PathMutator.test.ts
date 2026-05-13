import { describe, expect, test } from "bun:test";

import { PathMutator } from "@voltis/modules/Validation/Normalisation/PathMutator";

describe("PathMutator", () =>
{
    describe("setAtPath", () =>
    {
        test("writes a top-level key", () =>
        {
            const root: Record<string, unknown> = {};
            const ok = PathMutator.setAtPath(root, "name", "Luke");

            expect(ok).toBe(true);
            expect(root).toEqual({ name: "Luke" });
        });

        test("writes through an existing nested path", () =>
        {
            const root = { user: { profile: { name: "old" } } };
            const ok = PathMutator.setAtPath(root, "user.profile.name", "new");

            expect(ok).toBe(true);
            expect(root.user.profile.name).toBe("new");
        });

        test("auto-creates intermediate plain objects when missing", () =>
        {
            // The first prepare()-style use case for setAtPath: a path
            // whose middle segments do not exist yet. We populate them
            // with plain objects rather than fail, so authors can write
            // `set('user.profile.bio', 'X')` without first asserting
            // that `user` and `profile` exist.
            const root: Record<string, unknown> = {};
            const ok = PathMutator.setAtPath(root, "user.profile.bio", "Hello");

            expect(ok).toBe(true);
            expect(root).toEqual({ user: { profile: { bio: "Hello" } } });
        });

        test("refuses to write through forbidden prototype segments", () =>
        {
            // Prototype-pollution probe. A naive write helper would
            // allow `PathMutator.setAtPath({}, '__proto__.isAdmin', true)` to
            // mutate `Object.prototype` itself, silently flipping
            // unrelated objects. The blocklist must reject the write
            // before the segment is traversed.
            const root: Record<string, unknown> = {};
            const ok = PathMutator.setAtPath(root, "__proto__.isAdmin", true);

            expect(ok).toBe(false);
            expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
        });

        test("refuses constructor and prototype segments too", () =>
        {
            const root: Record<string, unknown> = {};

            expect(PathMutator.setAtPath(root, "constructor.prototype.leaked", true)).toBe(false);
            expect(PathMutator.setAtPath(root, "prototype.leaked", true)).toBe(false);
            expect(({} as { leaked?: boolean }).leaked).toBeUndefined();
        });

        test("refuses to traverse into an array (no auto-create on numeric segments)", () =>
        {
            // setAtPath only auto-creates plain objects. If the user
            // writes `arr.0.x` and `arr` is missing, the alternative
            // ("create an array? a stringly-keyed object?") is
            // ambiguous — the helper refuses rather than guess.
            const root: Record<string, unknown> = {};
            const ok = PathMutator.setAtPath(root, "items.0.name", "X");

            expect(ok).toBe(false);
            expect(root).toEqual({});
        });

        test("refuses when an intermediate segment is a primitive", () =>
        {
            const root = { foo: 5 } as unknown as Record<string, unknown>;
            const ok = PathMutator.setAtPath(root, "foo.bar", "X");

            expect(ok).toBe(false);
            expect(root).toEqual({ foo: 5 });
        });

        test("refuses when an intermediate segment is a class instance with a non-Object prototype", () =>
        {
            class CustomBox
            {
                public value: number = 1;
            }

            const root = { box: new CustomBox() } as unknown as Record<string, unknown>;
            const ok = PathMutator.setAtPath(root, "box.value", 42);

            expect(ok).toBe(false);
            // The original instance is preserved untouched.
            expect((root.box as CustomBox).value).toBe(1);
        });

        test("returns false for empty path", () =>
        {
            const root: Record<string, unknown> = {};
            expect(PathMutator.setAtPath(root, "", "X")).toBe(false);
            expect(root).toEqual({});
        });

        test("returns false when root is not a plain object", () =>
        {
            expect(PathMutator.setAtPath(null, "x", 1)).toBe(false);
            expect(PathMutator.setAtPath(undefined, "x", 1)).toBe(false);
            expect(PathMutator.setAtPath(42, "x", 1)).toBe(false);
            expect(PathMutator.setAtPath([], "x", 1)).toBe(false);
        });
    });

    describe("deleteAtPath", () =>
    {
        test("deletes a top-level key", () =>
        {
            const root: Record<string, unknown> = { a: 1, b: 2 };
            PathMutator.deleteAtPath(root, "a");

            expect(root).toEqual({ b: 2 });
            expect(Object.hasOwn(root, "a")).toBe(false);
        });

        test("deletes a nested leaf", () =>
        {
            const root = { user: { name: "Luke", age: 30 } };
            PathMutator.deleteAtPath(root, "user.age");

            expect(root.user).toEqual({ name: "Luke" } as typeof root.user);
        });

        test("no-op when the path is already absent", () =>
        {
            // Deleting a missing key must be silent rather than throw —
            // the chain helpers call `deleteAtPath` against expanded
            // wildcard paths, some of which may not exist.
            const root: Record<string, unknown> = { a: 1 };
            PathMutator.deleteAtPath(root, "b.c.d");

            expect(root).toEqual({ a: 1 });
        });

        test("refuses to delete forbidden prototype segments", () =>
        {
            const root: Record<string, unknown> = { a: 1 };
            PathMutator.deleteAtPath(root, "__proto__.toString");

            expect((root as object).toString).toBeDefined();
        });
    });

    describe("expandWildcardPath", () =>
    {
        test("returns the pattern as-is when there are no wildcards", () =>
        {
            // Non-wildcard patterns are echoed back without an existence
            // check. The downstream op decides what to do (trim no-ops
            // on missing values; default fills them; set writes them).
            expect(PathMutator.expandWildcardPath({ a: { b: 1 } }, "a.b")).toEqual(["a.b"]);
            expect(PathMutator.expandWildcardPath({}, "user.email")).toEqual(["user.email"]);
        });

        test("expands a single wildcard over an array", () =>
        {
            const root = {
                attendees: [
                    { email: "a@example.com" },
                    { email: "b@example.com" },
                    { email: "c@example.com" },
                ],
            };

            expect(PathMutator.expandWildcardPath(root, "attendees.*.email")).toEqual([
                "attendees.0.email",
                "attendees.1.email",
                "attendees.2.email",
            ]);
        });

        test("expands the suffix verbatim even when the post-wildcard key is missing", () =>
        {
            // Write-side ops (default, set) depend on this: defaulting
            // `attendees.*.email` against `{ attendees: [{}, {}] }`
            // must yield two paths to fill, not zero.
            const root = { attendees: [{}, { name: "A" }] };

            expect(PathMutator.expandWildcardPath(root, "attendees.*.email")).toEqual([
                "attendees.0.email",
                "attendees.1.email",
            ]);
        });

        test("returns an empty list when the wildcard target is not an array", () =>
        {
            expect(PathMutator.expandWildcardPath({ users: "not-array" }, "users.*.name")).toEqual([]);
            expect(PathMutator.expandWildcardPath({ users: { 0: { name: "X" } } }, "users.*.name")).toEqual([]);
            expect(PathMutator.expandWildcardPath({}, "users.*.name")).toEqual([]);
        });

        test("returns an empty list for an empty array", () =>
        {
            expect(PathMutator.expandWildcardPath({ tags: [] }, "tags.*.label")).toEqual([]);
        });

        test("expands nested wildcards", () =>
        {
            const root = {
                groups: [
                    { members: [{ name: "A" }, { name: "B" }] },
                    { members: [{ name: "C" }] },
                ],
            };

            expect(PathMutator.expandWildcardPath(root, "groups.*.members.*.name")).toEqual([
                "groups.0.members.0.name",
                "groups.0.members.1.name",
                "groups.1.members.0.name",
            ]);
        });

        test("handles a wildcard at the end of the pattern", () =>
        {
            const root = { tags: ["a", "b", "c"] };

            expect(PathMutator.expandWildcardPath(root, "tags.*")).toEqual([
                "tags.0",
                "tags.1",
                "tags.2",
            ]);
        });

        test("returns [] for an empty pattern", () =>
        {
            expect(PathMutator.expandWildcardPath({ a: 1 }, "")).toEqual([]);
        });

        test("walks numeric segments into arrays when no wildcard is involved at that position", () =>
        {
            // A mixed pattern: literal index, then wildcard. The
            // literal-index step still has to walk into the array
            // before the wildcard step runs.
            const root = {
                groups: [
                    { members: [{ name: "A" }, { name: "B" }] },
                ],
            };

            expect(PathMutator.expandWildcardPath(root, "groups.0.members.*.name")).toEqual([
                "groups.0.members.0.name",
                "groups.0.members.1.name",
            ]);
        });

        test("refuses to traverse through a prototype-polluted lookup", () =>
        {
            // The expansion uses `Object.hasOwn` on each non-wildcard,
            // non-numeric segment — so even if `Object.prototype` had
            // a stray key, the walk would still treat it as missing.
            // We don't actually mutate Object.prototype in the test;
            // the assertion is that a `__proto__` segment doesn't
            // resolve to the prototype itself.
            const root = { a: { b: 1 } };

            expect(PathMutator.expandWildcardPath(root, "__proto__.toString")).toEqual([
                "__proto__.toString",
            ]);
            // The pattern echoes (no wildcards) but the downstream
            // read/write helpers reject `__proto__` segments — so the
            // wildcard expander itself does not need to filter them.
        });
    });

    describe("readAtPath", () =>
    {
        test("walks a dot-notation path", () =>
        {
            // Thin re-export of `walkPath`. The detailed semantics
            // (Object.hasOwn guard, prototype-safety) are covered by
            // `walkPath`'s existing test surface. We just confirm the
            // re-export is wired correctly.
            expect(PathMutator.readAtPath({ user: { name: "Luke" } }, "user.name")).toBe("Luke");
            expect(PathMutator.readAtPath({ user: {} }, "user.name")).toBeUndefined();
            expect(PathMutator.readAtPath({}, "missing.path")).toBeUndefined();
        });
    });
});
