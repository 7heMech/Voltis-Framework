import { describe, expect, test } from "bun:test";

import { DataNormaliser } from "@voltis/modules/Validation/Normalisation/DataNormaliser";

describe("DataNormaliser", () =>
{
    describe("constructor and input coercion", () =>
    {
        test("clones the input so the original payload is never mutated", async () =>
        {
            // Input-mutation safety is the load-bearing invariant for
            // every chain method: prepare() hooks frequently keep a
            // reference to the raw body for logging or error reporting,
            // and any in-place mutation would leak through. The
            // constructor takes a `structuredClone` so the chain
            // operates on a private copy.
            const raw = { user: { name: "  Luke  " }, tags: ["a", "b"] };
            const builder = new DataNormaliser(raw);

            const result = await builder
                .trim("user.name")
                .set("user.role", "admin")
                .remove("tags");

            expect(result).toEqual({ user: { name: "Luke", role: "admin" } });
            expect(raw).toEqual({ user: { name: "  Luke  " }, tags: ["a", "b"] });
        });

        test("wraps null, undefined, primitive, and array inputs as an empty object", async () =>
        {
            // prepare() can receive anything because the raw request
            // body is `unknown`. Wrapping non-objects to `{}` lets the
            // chain still run without forcing callers to pre-guard;
            // the schema layer downstream produces the actual error
            // when the payload shape is wrong.
            expect(await new DataNormaliser(null)).toEqual({});
            expect(await new DataNormaliser(undefined)).toEqual({});
            expect(await new DataNormaliser("hello")).toEqual({});
            expect(await new DataNormaliser(42)).toEqual({});
            expect(await new DataNormaliser([1, 2, 3])).toEqual({});
        });

        test("preserves Date instances during cloning", async () =>
        {
            // `structuredClone` handles Date values natively — useful
            // when an upstream layer has already parsed dates from a
            // JSON body before prepare() runs.
            const date = new Date("2026-05-12T10:00:00.000Z");
            const result = await new DataNormaliser({ event: { startsAt: date } });

            const cloned = (result as { event: { startsAt: Date } }).event.startsAt;
            expect(cloned).toBeInstanceOf(Date);
            expect(cloned.getTime()).toBe(date.getTime());
            expect(cloned).not.toBe(date);
        });

        test("wraps class instances with a non-Object prototype as an empty object (regression: structuredClone would otherwise crash)", async () =>
        {
            // Regression: an earlier version of `toPlainObject` only
            // rejected `null` / `undefined` / primitives / arrays and
            // let any class instance through. The constructor then
            // calls `structuredClone(rawData)`, which throws
            // `DataCloneError` on values with non-cloneable internal
            // slots (Map, Set, instances with method-bearing
            // prototypes in some runtimes). The fix tightens the
            // guard to "plain object only" — matching
            // `PathMutator.isPlainObject` — so anything class-shaped
            // falls back to `{}` and the chain stays usable. The
            // schema layer downstream is what surfaces the real
            // "expected object payload" error.

            class CustomPayload
            {
                public name: string = "Luke";
            }

            const result = await new DataNormaliser(new CustomPayload());
            expect(result).toEqual({});
        });

        test("wraps Map and Set inputs as an empty object", async () =>
        {
            // Same class-instance contract, but for the two built-in
            // collection types most likely to show up at the prepare()
            // boundary if an upstream middleware decided to be clever
            // about decoding form bodies. Both would otherwise reach
            // `structuredClone` and crash in some runtimes.
            const map = new Map([["name", "Luke"]]);
            const set = new Set(["a", "b"]);

            expect(await new DataNormaliser(map)).toEqual({});
            expect(await new DataNormaliser(set)).toEqual({});
        });

        test("accepts objects created via Object.create(null) — a null prototype is still 'plain'", async () =>
        {
            // The `isPlainObject` contract explicitly accepts null-
            // prototype objects as plain. They're the canonical "no
            // inherited surprises" shape, and rejecting them would
            // make `{ __proto__: null, ... }`-style payloads (used
            // defensively in some upstream layers to avoid prototype
            // pollution) fail unnecessarily.
            const nullProto = Object.create(null) as Record<string, unknown>;
            nullProto.name = "Luke";

            const result = await new DataNormaliser(nullProto).trim("name");
            expect(result).toEqual({ name: "Luke" });
        });
    });

    describe("trim", () =>
    {
        test("trims leading and trailing whitespace on top-level paths", async () =>
        {
            const result = await new DataNormaliser({ title: "  Hello  " }).trim("title");
            expect(result).toEqual({ title: "Hello" });
        });

        test("accepts multiple paths in a single call", async () =>
        {
            const result = await new DataNormaliser({
                title:    "  A  ",
                subtitle: "  B  ",
            }).trim("title", "subtitle");

            expect(result).toEqual({ title: "A", subtitle: "B" });
        });

        test("trims through wildcard paths", async () =>
        {
            const result = await new DataNormaliser({
                attendees: [
                    { email: "  a@example.com  " },
                    { email: "  b@example.com  " },
                ],
            }).trim("attendees.*.email");

            expect(result).toEqual({
                attendees: [
                    { email: "a@example.com" },
                    { email: "b@example.com" },
                ],
            });
        });

        test("leaves non-strings untouched", async () =>
        {
            const result = await new DataNormaliser({
                title:    "  trimmed  ",
                count:    5,
                active:   true,
                missing:  null,
                tags:     ["  tag  "],
            }).trim("title", "count", "active", "missing");

            expect(result).toEqual({
                title:   "trimmed",
                count:   5,
                active:  true,
                missing: null,
                tags:    ["  tag  "],
            });
        });

        test("preserves emoji and combining-mark sequences", async () =>
        {
            // Edge case: trim must not corrupt grapheme clusters. The
            // wrapping spaces are real ASCII spaces; the content is a
            // combining-mark é (U+0065 + U+0301) followed by an emoji.
            const eAcute = "é";
            const result = await new DataNormaliser({
                name: `  ${eAcute}lephant 🐘  `,
            }).trim("name");

            expect(result).toEqual({ name: `${eAcute}lephant 🐘` });
        });

        test("trimming a whitespace-only string yields an empty string", async () =>
        {
            const result = await new DataNormaliser({ name: "   " }).trim("name");
            expect(result).toEqual({ name: "" });
        });
    });

    describe("collapseWhitespace", () =>
    {
        test("collapses runs of whitespace (spaces, tabs, newlines) to a single space", async () =>
        {
            const result = await new DataNormaliser({
                bio: "Loves   coding\tand\nlong walks",
            }).collapseWhitespace("bio");

            expect(result).toEqual({ bio: "Loves coding and long walks" });
        });

        test("composes naturally with .trim() to produce a canonical single-spaced form", async () =>
        {
            const result = await new DataNormaliser({
                bio: "  Loves    coding  ",
            })
                .trim("bio")
                .collapseWhitespace("bio");

            expect(result).toEqual({ bio: "Loves coding" });
        });

        test("no-op on non-strings", async () =>
        {
            const result = await new DataNormaliser({ count: 42 }).collapseWhitespace("count");
            expect(result).toEqual({ count: 42 });
        });
    });

    describe("toLowerCase and toUpperCase", () =>
    {
        test("toLowerCase folds ASCII", async () =>
        {
            const result = await new DataNormaliser({ email: "Luke@EXAMPLE.com" }).toLowerCase("email");
            expect(result).toEqual({ email: "luke@example.com" });
        });

        test("toUpperCase folds ASCII", async () =>
        {
            const result = await new DataNormaliser({ code: "abc-123" }).toUpperCase("code");
            expect(result).toEqual({ code: "ABC-123" });
        });

        test("passes emoji through unchanged on toLowerCase and toUpperCase", async () =>
        {
            // String.prototype.toLowerCase / toUpperCase leave emoji
            // alone — but the test pins that behaviour so a future
            // "smarter" Unicode case fold cannot quietly corrupt
            // emoji-bearing fields.
            const result = await new DataNormaliser({ tag: "Hello 🐘 World" })
                .toLowerCase("tag")
                .toUpperCase("tag");

            expect(result).toEqual({ tag: "HELLO 🐘 WORLD" });
        });

        test("no-op on non-strings", async () =>
        {
            const result = await new DataNormaliser({
                value: 42,
                active: true,
            }).toLowerCase("value", "active");

            expect(result).toEqual({ value: 42, active: true });
        });
    });

    describe("split", () =>
    {
        test("splits a CSV string and trims each piece, dropping empty pieces", async () =>
        {
            // The exact case the existing prepare() docs example does
            // by hand: split a comma-separated string into an array.
            const result = await new DataNormaliser({
                tags: "  one, two ,three,,  four  ",
            }).split("tags", ",");

            expect(result).toEqual({ tags: ["one", "two", "three", "four"] });
        });

        test("accepts a RegExp separator", async () =>
        {
            const result = await new DataNormaliser({
                tags: "one; two , three",
            }).split("tags", /[,;]/);

            expect(result).toEqual({ tags: ["one", "two", "three"] });
        });

        test("empty string yields an empty array, not a one-element [\"\"]", async () =>
        {
            // `"".split(",")` returns `[""]`, which then gets filtered
            // out — the documented contract is that empty input
            // produces an empty array.
            const result = await new DataNormaliser({ tags: "" }).split("tags", ",");
            expect(result).toEqual({ tags: [] });
        });

        test("no-op on non-strings", async () =>
        {
            const result = await new DataNormaliser({
                tags: ["already", "an", "array"],
            }).split("tags", ",");

            expect(result).toEqual({ tags: ["already", "an", "array"] });
        });
    });

    describe("toNumber and toInteger", () =>
    {
        test("toNumber coerces numeric strings", async () =>
        {
            const result = await new DataNormaliser({
                age:   "42",
                price: "9.99",
            }).toNumber("age", "price");

            expect(result).toEqual({ age: 42, price: 9.99 });
        });

        test("toNumber leaves unparseable strings untouched so the schema can reject them", async () =>
        {
            // The defensive contract: `toNumber('foo')` must NOT
            // produce `NaN`, because a schema's `v.number()` would
            // then report "expected a number" with no clue that the
            // input was the literal string `"foo"`. Leaving the
            // original string in place keeps the error meaningful.
            const result = await new DataNormaliser({
                age:    "not a number",
                empty:  "",
                spaces: "   ",
            }).toNumber("age", "empty", "spaces");

            expect(result).toEqual({
                age:    "not a number",
                empty:  "",
                spaces: "   ",
            });
        });

        test("toNumber leaves existing numbers and booleans alone", async () =>
        {
            const result = await new DataNormaliser({
                age:    42,
                active: true,
            }).toNumber("age", "active");

            expect(result).toEqual({ age: 42, active: true });
        });

        test("toNumber leaves the literal strings 'Infinity' and '-Infinity' (and overflowing scientific notation) untouched", async () =>
        {
            // Regression: `Number("Infinity") === Infinity` and is not
            // NaN, so it would otherwise slip past the NaN-only guard
            // and silently replace the user's string input with the JS
            // `Infinity` value. That repeats the exact UX failure mode
            // the strict-parse fix exists to prevent (a string input
            // becoming a synthesised numeric that the schema's error
            // message can't reference). The `isFinite` guard catches
            // both the literal "Infinity" strings and oversized
            // scientific-notation inputs like "1e1000" that overflow
            // `Number` to `Infinity` during conversion.
            const result = await new DataNormaliser({
                pos:      "Infinity",
                neg:      "-Infinity",
                overflow: "1e1000",
            }).toNumber("pos", "neg", "overflow");

            expect(result).toEqual({
                pos:      "Infinity",
                neg:      "-Infinity",
                overflow: "1e1000",
            });
        });

        test("toInteger truncates floats and parses integer strings", async () =>
        {
            const result = await new DataNormaliser({
                price:    "42.7",
                quantity: 9.99,
            }).toInteger("price", "quantity");

            expect(result).toEqual({ price: 42, quantity: 9 });
        });

        test("toInteger leaves NaN and Infinity untouched", async () =>
        {
            const result = await new DataNormaliser({
                bad:      Number.NaN,
                infinite: Number.POSITIVE_INFINITY,
            }).toInteger("bad", "infinite");

            // NaN compares non-equal to itself, so we have to dig the
            // value out rather than use toEqual which would treat the
            // two NaNs as matching by SameValue.
            expect(Number.isNaN((result as { bad: number }).bad)).toBe(true);
            expect((result as { infinite: number }).infinite).toBe(Number.POSITIVE_INFINITY);
        });

        test("toInteger leaves the literal strings 'Infinity' and '-Infinity' (and overflowing scientific notation) untouched", async () =>
        {
            // Same regression as the toNumber sibling test, applied
            // symmetrically to the integer coercer. Without an
            // `isFinite` guard on the string branch, `"Infinity"`
            // would coerce to the JS `Infinity` value (since
            // `Number("Infinity")` is a real, non-NaN number), and
            // `Math.trunc(Infinity)` is `Infinity` — handing the
            // schema a synthesised numeric instead of the original
            // string.
            const result = await new DataNormaliser({
                pos:      "Infinity",
                neg:      "-Infinity",
                overflow: "1e1000",
            }).toInteger("pos", "neg", "overflow");

            expect(result).toEqual({
                pos:      "Infinity",
                neg:      "-Infinity",
                overflow: "1e1000",
            });
        });

        test("toInteger leaves partial-numeric strings untouched (regression: parseInt would silently truncate)", async () =>
        {
            // Regression for a bug in the original implementation that
            // used `parseInt(value, 10)`. `parseInt("42abc", 10)` is
            // `42` — it stops at the first non-digit and discards the
            // rest. So an input like `{ age: "42abc" }` would silently
            // coerce to `42`, the schema's `v.integer()` would accept
            // it, and the original malformed string would never reach
            // the error message. The fix switched to `Number(value)`,
            // which is strict: any trailing non-numeric character
            // produces `NaN`, the defensive guard then returns the
            // original string, and the schema can reject it cleanly.
            const result = await new DataNormaliser({
                age:           "42abc",
                multiDot:      "1.2.3",
                purelyAlpha:   "abc",
                trailingSpace: "42 cm",
            }).toInteger("age", "multiDot", "purelyAlpha", "trailingSpace");

            expect(result).toEqual({
                age:           "42abc",
                multiDot:      "1.2.3",
                purelyAlpha:   "abc",
                trailingSpace: "42 cm",
            });
        });
    });

    describe("toBoolean", () =>
    {
        test("recognises the documented truthy and falsy strings (case-insensitive, trimmed)", async () =>
        {
            const result = await new DataNormaliser({
                t1: "true",
                t2: "TRUE",
                t3: "  1  ",
                t4: "Yes",
                t5: "on",
                f1: "false",
                f2: "FALSE",
                f3: "0",
                f4: "no",
                f5: "OFF",
                f6: "",
            }).toBoolean("t1", "t2", "t3", "t4", "t5", "f1", "f2", "f3", "f4", "f5", "f6");

            expect(result).toEqual({
                t1: true, t2: true, t3: true, t4: true, t5: true,
                f1: false, f2: false, f3: false, f4: false, f5: false, f6: false,
            });
        });

        test("leaves anything outside the recognised set untouched", async () =>
        {
            const result = await new DataNormaliser({
                ambiguous: "maybe",
                literal:   "TruE-ish",
            }).toBoolean("ambiguous", "literal");

            expect(result).toEqual({ ambiguous: "maybe", literal: "TruE-ish" });
        });

        test("leaves existing booleans alone", async () =>
        {
            const result = await new DataNormaliser({
                active: true,
                hidden: false,
            }).toBoolean("active", "hidden");

            expect(result).toEqual({ active: true, hidden: false });
        });
    });

    describe("toDate", () =>
    {
        test("coerces a valid ISO 8601 string to a Date", async () =>
        {
            const result = await new DataNormaliser({
                startsAt: "2026-05-12T10:00:00.000Z",
            }).toDate("startsAt");

            const date = (result as { startsAt: Date }).startsAt;
            expect(date).toBeInstanceOf(Date);
            expect(date.toISOString()).toBe("2026-05-12T10:00:00.000Z");
        });

        test("leaves unparseable date strings as the original string", async () =>
        {
            // Mirrors the toNumber contract: if the downstream date
            // validator (`v.instant`, `v.localDate`, etc.) rejects the
            // value, the user wants the failure message to reference
            // the actual input ("not a date"), not "Invalid Date".
            const result = await new DataNormaliser({
                startsAt: "not a date",
            }).toDate("startsAt");

            expect(result).toEqual({ startsAt: "not a date" });
        });

        test("leaves existing Date instances and non-strings alone", async () =>
        {
            const existing = new Date("2026-01-01T00:00:00.000Z");
            const result = await new DataNormaliser({
                startsAt: existing,
                count:    42,
            }).toDate("startsAt", "count");

            // The Date is preserved (though structuredClone clones it,
            // so identity is not, but value is).
            expect((result as { startsAt: Date }).startsAt).toBeInstanceOf(Date);
            expect((result as { startsAt: Date }).startsAt.getTime()).toBe(existing.getTime());
            expect((result as { count: number }).count).toBe(42);
        });
    });

    describe("unique", () =>
    {
        test("dedupes an array of primitive values", async () =>
        {
            const result = await new DataNormaliser({
                tags: ["a", "b", "a", "c", "b"],
            }).unique("tags");

            expect(result).toEqual({ tags: ["a", "b", "c"] });
        });

        test("dedupes NaN with itself (Set semantics)", async () =>
        {
            // JS quirk worth pinning: `NaN !== NaN`, but `new Set([NaN, NaN])`
            // collapses to a single entry. The chain helper inherits
            // that semantic from `new Set(...)` because writing custom
            // NaN handling would be a footgun.
            const result = await new DataNormaliser({
                values: [Number.NaN, Number.NaN, 1, 1],
            }).unique("values");

            const values = (result as { values: number[] }).values;
            expect(values).toHaveLength(2);
            expect(Number.isNaN(values[0])).toBe(true);
            expect(values[1]).toBe(1);
        });

        test("preserves distinct object references — object dedupe belongs on the schema chain", async () =>
        {
            // Deliberate design split: `normalise().unique()` is for
            // primitive arrays only and uses Set identity equality.
            // Object arrays should be deduped on the schema chain
            // (`v.array(...).unique()` — supports deep equality,
            // projection, custom comparators, and raises a proper
            // ValidationException on duplicates instead of silently
            // dropping them, which is the right "fail loud" behaviour
            // for ambiguous input).
            const result = await new DataNormaliser({
                items: [{ id: 1 }, { id: 1 }, { id: 2 }],
            }).unique("items");

            expect(result).toEqual({ items: [{ id: 1 }, { id: 1 }, { id: 2 }] });
        });

        test("no-op on non-arrays", async () =>
        {
            const result = await new DataNormaliser({ tags: "not an array" }).unique("tags");
            expect(result).toEqual({ tags: "not an array" });
        });
    });

    describe("default", () =>
    {
        test("fills an undefined leaf when the parent object exists", async () =>
        {
            const result = await new DataNormaliser({ user: {} }).default("user.role", "guest");
            expect(result).toEqual({ user: { role: "guest" } });
        });

        test("does NOT auto-create the parent container", async () =>
        {
            // The plan's hard rule: default only fills, it does not
            // invent. If `user` is missing, defaulting `user.role`
            // does nothing — the field simply isn't present yet.
            const result = await new DataNormaliser({}).default("user.role", "guest");
            expect(result).toEqual({});
        });

        test("does NOT fill present-but-falsy values (null, 0, false, empty string)", async () =>
        {
            // The whole point of `default` over `set`: present values
            // are sacred even when they're falsy. Filling `null` would
            // silently rewrite an explicit "set to nothing" signal
            // from the client.
            const result = await new DataNormaliser({
                a: null,
                b: 0,
                c: "",
                d: false,
            })
                .default("a", "X")
                .default("b", 99)
                .default("c", "fallback")
                .default("d", true);

            expect(result).toEqual({ a: null, b: 0, c: "", d: false });
        });

        test("fills missing wildcard leaves on each array element", async () =>
        {
            const result = await new DataNormaliser({
                attendees: [{ email: "a@example.com" }, { name: "B" }, {}],
            }).default("attendees.*.role", "guest");

            expect(result).toEqual({
                attendees: [
                    { email: "a@example.com", role: "guest" },
                    { name: "B",              role: "guest" },
                    {                         role: "guest" },
                ],
            });
        });

        test("fills a top-level missing key", async () =>
        {
            const result = await new DataNormaliser({}).default("status", "draft");
            expect(result).toEqual({ status: "draft" });
        });
    });

    describe("set", () =>
    {
        test("overwrites an existing value unconditionally", async () =>
        {
            const result = await new DataNormaliser({ role: "user" }).set("role", "admin");
            expect(result).toEqual({ role: "admin" });
        });

        test("auto-creates intermediate plain objects when missing", async () =>
        {
            const result = await new DataNormaliser({}).set("user.profile.bio", "Hi");
            expect(result).toEqual({ user: { profile: { bio: "Hi" } } });
        });

        test("does NOT auto-create array containers", async () =>
        {
            // Path is `arr.0.x` with `arr` absent. Auto-creating an
            // array vs. a numeric-keyed object is ambiguous and the
            // chain refuses to guess.
            const result = await new DataNormaliser({}).set("items.0.name", "X");
            expect(result).toEqual({});
        });

        test("writes through wildcards at the prefix", async () =>
        {
            const result = await new DataNormaliser({
                users: [{ name: "A" }, { name: "B" }],
            }).set("users.*.active", true);

            expect(result).toEqual({
                users: [
                    { name: "A", active: true },
                    { name: "B", active: true },
                ],
            });
        });

        test("refuses to write through prototype-polluting segments", async () =>
        {
            const result = await new DataNormaliser({}).set("__proto__.isAdmin", true);

            expect(result).toEqual({});
            expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
        });
    });

    describe("remove", () =>
    {
        test("deletes a top-level key", async () =>
        {
            const result = await new DataNormaliser({ a: 1, b: 2 }).remove("a");
            expect(result).toEqual({ b: 2 });
        });

        test("accepts multiple paths in a single call", async () =>
        {
            const result = await new DataNormaliser({
                a: 1, b: 2, c: 3,
            }).remove("a", "c");

            expect(result).toEqual({ b: 2 });
        });

        test("removes through wildcards", async () =>
        {
            const result = await new DataNormaliser({
                users: [
                    { name: "A", token: "secret-1" },
                    { name: "B", token: "secret-2" },
                ],
            }).remove("users.*.token");

            expect(result).toEqual({
                users: [{ name: "A" }, { name: "B" }],
            });
        });

        test("no-op when the key is already absent", async () =>
        {
            const result = await new DataNormaliser({ a: 1 }).remove("nonexistent");
            expect(result).toEqual({ a: 1 });
        });
    });

    describe("rename", () =>
    {
        test("moves a top-level value to a new path", async () =>
        {
            const result = await new DataNormaliser({
                user_id: 42,
                name:    "Luke",
            }).rename("user_id", "userId");

            expect(result).toEqual({ userId: 42, name: "Luke" });
        });

        test("no-op when fromPath is missing", async () =>
        {
            const result = await new DataNormaliser({ a: 1 }).rename("missing", "elsewhere");
            expect(result).toEqual({ a: 1 });
        });

        test("overwrites toPath when it already exists", async () =>
        {
            // Documented behaviour: the rename is a `set` followed by
            // a `delete`, so collisions on `toPath` follow set's
            // last-write-wins rule. Callers who need a safer merge
            // should pre-check and use `.transform()`.
            const result = await new DataNormaliser({
                userId:  "new",
                user_id: "old",
            }).rename("user_id", "userId");

            expect(result).toEqual({ userId: "old" });
        });

        test("auto-creates intermediate plain objects in toPath", async () =>
        {
            const result = await new DataNormaliser({
                bio: "Hello",
            }).rename("bio", "profile.about.bio");

            expect(result).toEqual({ profile: { about: { bio: "Hello" } } });
        });

        test("no-op when fromPath equals toPath", async () =>
        {
            // Pathological but cheap to guard against: a same-path
            // rename would otherwise read, write, and then delete
            // the same key — a destructive no-op.
            const result = await new DataNormaliser({ id: 1 }).rename("id", "id");
            expect(result).toEqual({ id: 1 });
        });
    });

    describe("transform", () =>
    {
        test("applies a synchronous transform", async () =>
        {
            const result = await new DataNormaliser({ name: "luke" })
                .transform("name", value => (value as string).toUpperCase());

            expect(result).toEqual({ name: "LUKE" });
        });

        test("awaits an async transform", async () =>
        {
            // The escape hatch must support IO — the whole reason
            // `prepare()` itself is async. We yield once via
            // `Promise.resolve` to prove the value is genuinely
            // awaited, not just an already-settled Promise.
            const result = await new DataNormaliser({ token: "abc" })
                .transform("token", async value =>
                {
                    await Promise.resolve();
                    return `decoded-${value as string}`;
                });

            expect(result).toEqual({ token: "decoded-abc" });
        });

        test("transform across wildcards", async () =>
        {
            const result = await new DataNormaliser({
                prices: [10, 20, 30],
            }).transform("prices.*", value => (value as number) * 2);

            expect(result).toEqual({ prices: [20, 40, 60] });
        });

        test("subsequent ops see the transformed value", async () =>
        {
            // Operations are applied in declared order; the test
            // proves that ordering is preserved across sync/async
            // boundaries.
            const result = await new DataNormaliser({ name: "luke" })
                .transform("name", value => `${value}-suffix`)
                .toUpperCase("name");

            expect(result).toEqual({ name: "LUKE-SUFFIX" });
        });

        test("transform returning undefined clears the field by writing undefined back", async () =>
        {
            // Documented behaviour: returning undefined from the
            // callback writes undefined back to the path. The chain
            // does not strip the key — userland that wants to remove
            // a key uses `.remove(...)` explicitly.
            const result = await new DataNormaliser({ secret: "abc" })
                .transform("secret", () => undefined);

            expect((result as { secret: unknown }).secret).toBeUndefined();
            // The key itself is still present so the schema can see
            // and report on it if `required()`.
            expect(Object.hasOwn(result as object, "secret")).toBe(true);
        });

        test("skips transform when the value at path is undefined", async () =>
        {
            // The callback must not run against a missing field —
            // otherwise the schema-agnostic `transform` would have
            // to defend against `undefined` in every userland
            // callback. Use `.default(...)` first when you need the
            // callback to run unconditionally.
            let callbackRan = false;
            const result = await new DataNormaliser({})
                .transform("missing", value =>
                {
                    callbackRan = true;
                    return value;
                });

            expect(callbackRan).toBe(false);
            expect(result).toEqual({});
        });
    });

    describe("chaining and ordering", () =>
    {
        test("ops apply in the order they were declared", async () =>
        {
            // Demonstrates the canonical email-normalisation chain
            // and pins the contract that trim → collapseWhitespace →
            // lowercase produces predictable output even on payloads
            // with messy internal whitespace.
            const result = await new DataNormaliser({
                email: "  Luke@\tExample.com  ",
            })
                .trim("email")
                .collapseWhitespace("email")
                .toLowerCase("email");

            expect(result).toEqual({ email: "luke@ example.com" });
        });

        test("the full target API example from the plan produces the expected shape", async () =>
        {
            // The exact example used to justify the feature: trim
            // the title, location, and each attendee email; then
            // lowercase the emails so the schema's identity-
            // projection deduper can spot case-insensitive duplicates.
            const result = await new DataNormaliser({
                title:    "  Standup  ",
                location: "  Room 4  ",
                attendees: [
                    { name: "Luke",  email: "  Luke@Example.com " },
                    { name: "Alice", email: "  ALICE@Example.com" },
                ],
            })
                .trim("title", "location", "attendees.*.email")
                .toLowerCase("attendees.*.email");

            expect(result).toEqual({
                title:    "Standup",
                location: "Room 4",
                attendees: [
                    { name: "Luke",  email: "luke@example.com" },
                    { name: "Alice", email: "alice@example.com" },
                ],
            });
        });
    });

    describe("thenable behaviour", () =>
    {
        test("await on the builder triggers and resolves to the prepared payload", async () =>
        {
            // The builder is `PromiseLike<unknown>`. Returning it from
            // an `async prepare()` works because Promise.resolve
            // unwraps thenables.
            const result = await new DataNormaliser({ name: "  Luke  " }).trim("name");
            expect(result).toEqual({ name: "Luke" });
        });

        test("explicit .toResult() returns the same value as awaiting", async () =>
        {
            const builder = new DataNormaliser({ name: "  Luke  " }).trim("name");
            const viaAwait = await builder;
            const viaToResult = await builder.toResult();

            expect(viaAwait).toEqual({ name: "Luke" });
            expect(viaToResult).toEqual({ name: "Luke" });
        });

        test("memoises — operations apply exactly once across multiple awaits", async () =>
        {
            // Without memoisation, each await would re-run the queued
            // ops. A `.transform()` that increments a counter is a
            // good probe for this — every extra application would
            // bump the recorded value past 1.
            let invocations = 0;
            const builder = new DataNormaliser({ count: 0 })
                .transform("count", value =>
                {
                    invocations++;
                    return (value as number) + 1;
                });

            await builder;
            await builder;
            const final = await builder.toResult();

            expect(invocations).toBe(1);
            expect(final).toEqual({ count: 1 });
        });

        test("throws when a chain method is called after the builder has been resolved", async () =>
        {
            // The contract is "build, then resolve". Adding ops after
            // a resolve would silently no-op (the memoised result has
            // already been computed) — better to throw and surface
            // the misuse than to discard ops.
            const builder = new DataNormaliser({ name: "Luke" });
            await builder;

            expect(() => builder.trim("name")).toThrow(/cannot add operations/i);
        });
    });

    describe("defensive cases (type-domain hazards)", () =>
    {
        test("missing path is a no-op for read-side ops", async () =>
        {
            const result = await new DataNormaliser({ a: 1 })
                .trim("missing.nested.path")
                .toLowerCase("absent");

            expect(result).toEqual({ a: 1 });
        });

        test("wildcard on a non-array target is a no-op across every op", async () =>
        {
            const result = await new DataNormaliser({ users: "not-array" })
                .trim("users.*.name")
                .toLowerCase("users.*.email")
                .set("users.*.active", true)
                .remove("users.*.token");

            expect(result).toEqual({ users: "not-array" });
        });

        test("wildcard target that is null is a no-op across every op", async () =>
        {
            const result = await new DataNormaliser({ a: null })
                .trim("a.*.name")
                .toLowerCase("a.*.email")
                .set("a.*.x", 1)
                .remove("a.*.token");

            expect(result).toEqual({ a: null });
        });

        test("wildcard target that is missing (no key at all) is a no-op", async () =>
        {
            // The same defensive guarantee for fields that were never
            // present on the input. Wildcards expand to `[]` when the
            // prefix walk fails, so every op silently skips.
            const result = await new DataNormaliser({})
                .trim("users.*.name")
                .set("users.*.active", true);

            expect(result).toEqual({});
        });

        test("string ops against a number / boolean / null are no-ops", async () =>
        {
            const result = await new DataNormaliser({
                num: 42,
                bool: true,
                nullVal: null,
            })
                .trim("num", "bool", "nullVal")
                .toLowerCase("num", "bool", "nullVal")
                .toUpperCase("num", "bool", "nullVal");

            expect(result).toEqual({ num: 42, bool: true, nullVal: null });
        });

        test("rejects prototype-polluting segments across set, default, and rename", async () =>
        {
            const result = await new DataNormaliser({})
                .set("__proto__.isAdmin", true)
                .default("constructor.prototype.leaked", true)
                .rename("__proto__", "compromised");

            expect(result).toEqual({});
            expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
            expect(({} as { leaked?: boolean }).leaked).toBeUndefined();
        });
    });

    describe("error path", () =>
    {
        test("a throwing async transform rejects the chain", async () =>
        {
            // The thenable contract: a rejection in any op should
            // propagate through the awaiting `prepare()` so the
            // framework's exception handler chain can surface it.
            const builder = new DataNormaliser({ token: "abc" })
                .transform("token", async () =>
                {
                    throw new Error("decoding failed");
                });

            await expect(builder.toResult()).rejects.toThrow("decoding failed");
        });
    });
});
