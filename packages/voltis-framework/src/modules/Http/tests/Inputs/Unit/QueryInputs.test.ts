import { describe, expect, test } from "bun:test";

import { QueryInputs } from "#voltis/modules/Http/Inputs/QueryInputs";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { KeyExpansionError } from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { v } from "#voltis/modules/Validation/Helpers/v";

// `QueryInputs` is the typed accessor wrapping the parsed
// `URLSearchParams` from a request's URL. It carries two intertwined
// responsibilities:
//
//   1. Sync raw access — `get`, `getAll`, `has`, `filled`, `only`,
//      `except`, `all`. These exist as a convenience layer on top of
//      `URLSearchParams`; the raw object remains reachable via
//      `request.url.searchParams` for callers that need it.
//   2. Async typed coercion — `as(name, v.*)` and the Result-flavoured
//      `tryAs(...)`. These hand the raw string to the validator
//      (after pre-coercion for `NumberField` / `BooleanField` via
//      `InputValueCoercer`) and either return the typed value or
//      surface a `ValidationException`.
//
// Tests are grouped by responsibility. Adversarial cases (repeated
// keys, empty values, missing keys, NaN footguns, frozen-result
// invariants) live alongside the happy paths because the wire is
// hostile and these accessors run on every request.

// A stateless engine-default expander, shared across the suite (its limits don't vary). Each
// `QueryInputs` is still built fresh per call so no parsed state leaks across tests.
const expander = new BracketKeyExpander();

function inputs(queryString: string): QueryInputs
{
    // `URLSearchParams` accepts the bare `?foo=bar` style with or
    // without the leading `?`. Building a fresh instance per test
    // keeps state-leak across tests impossible.
    return new QueryInputs(new URLSearchParams(queryString), expander);
}

describe("QueryInputs", () => {
    describe("get(name) — single-value lookup", () => {
        test("returns the value for a present key", () => {
            const result = inputs("q=hello").get("q");

            expect(result).toBe("hello");
        });

        test("returns null for an absent key — never undefined", () => {
            // The `null` return matches `URLSearchParams.get` and the
            // existing `tryDateHeader` convention. Callers branch on
            // `=== null`, so undefined would be a quiet behaviour shift.
            const result = inputs("q=hello").get("missing");

            expect(result).toBeNull();
        });

        test("returns the empty string for `?foo=` (key present, value empty)", () => {
            // Pin: empty value is NOT the same as missing key. `get`
            // returns `""` here; `has` returns true; `filled` returns
            // false. The three accessors must remain distinguishable.
            const result = inputs("foo=").get("foo");

            expect(result).toBe("");
        });

        test("returns the last value for a repeated bare key (?tag=a&tag=b → 'b')", () => {
            // A repeated bare key (no brackets) collapses last-value-wins in the expanded
            // view — arrays are opt-in via `tag[]`. `getAll` still returns every occurrence.
            const result = inputs("tag=a&tag=b").get("tag");

            expect(result).toBe("b");
        });

        test("key lookup is case-sensitive (URL spec — `Foo` !== `foo`)", () => {
            // Unlike HTTP headers, query parameters are case-sensitive
            // per RFC 3986. The accessor must not silently lowercase
            // either side of the comparison.
            const params = inputs("Foo=bar");

            expect(params.get("Foo")).toBe("bar");
            expect(params.get("foo")).toBeNull();
        });
    });

    describe("getAll(name) — repeated-value lookup", () => {
        test("returns every value for a repeated key, in URL order", () => {
            const result = inputs("tag=a&tag=b&tag=c").getAll("tag");

            expect(result).toEqual(["a", "b", "c"]);
        });

        test("returns an empty array for an absent key — not null, not undefined", () => {
            // The array return type is uniform: code that iterates
            // `for (const t of query.getAll('tag'))` must always be
            // safe, even when no values are present.
            const result = inputs("q=hello").getAll("missing");

            expect(result).toEqual([]);
        });

        test("returns a single-element array for a single occurrence", () => {
            const result = inputs("tag=only").getAll("tag");

            expect(result).toEqual(["only"]);
        });
    });

    describe("has(name) — key-presence check", () => {
        test("returns true for a key with a value", () => {
            expect(inputs("foo=bar").has("foo")).toBe(true);
        });

        test("returns true for a key with an empty value (`?foo=`) — presence is not value", () => {
            // The user submitted the form with the field empty. That
            // is structurally different from omitting the key, and
            // `has` is the accessor that exposes the distinction.
            expect(inputs("foo=").has("foo")).toBe(true);
        });

        test("returns true for a bare key with no `=` (`?foo`)", () => {
            // `URLSearchParams` parses `?foo` as `foo=""`. Worth
            // pinning explicitly because some frameworks treat bare
            // keys differently.
            expect(inputs("foo").has("foo")).toBe(true);
        });

        test("returns false for an absent key", () => {
            expect(inputs("foo=bar").has("missing")).toBe(false);
        });
    });

    describe("filled(name) — meaningful-value check", () => {
        // The `filled` accessor exists for the common "did the user
        // submit something for this field?" question. Empty strings
        // are treated as unfilled because the only way to express
        // "absent" in a URL is to omit the key.

        test("returns true for a present, non-empty value", () => {
            expect(inputs("name=Alice").filled("name")).toBe(true);
        });

        test("returns false for an empty value (`?name=`) — empty counts as unfilled", () => {
            // The whole reason `filled` exists alongside `has`:
            // distinguishing "submitted the field empty" from
            // "submitted the field with content".
            expect(inputs("name=").filled("name")).toBe(false);
        });

        test("returns false for an absent key", () => {
            expect(inputs("other=x").filled("name")).toBe(false);
        });

        test("returns true for whitespace-only values — `filled` only checks emptiness, not meaningfulness", () => {
            // Documenting the contract: `filled` is an emptiness
            // check, not a "useful content" check. Callers that need
            // to reject whitespace-only input must validate
            // explicitly (`v.string().min(1)` after trimming, etc.).
            expect(inputs("name=%20%20").filled("name")).toBe(true);
        });
    });

    describe("only(names) — projection to named keys", () => {
        test("returns an object containing only the named keys", () => {
            const result = inputs("a=1&b=2&c=3").only(["a", "c"]);

            expect(result).toEqual({ a: "1", c: "3" });
        });

        test("omits absent keys rather than including them as undefined", () => {
            // Pin: the result is a clean record of present values.
            // Code that does `Object.keys(only(...))` to count
            // submitted fields relies on this — undefined values
            // would inflate the count.
            const result = inputs("a=1").only(["a", "b", "c"]);

            expect(result).toEqual({ a: "1" });
            expect("b" in result).toBe(false);
        });

        test("for a repeated bare key, takes the last value (matches `.get(name)` semantics)", () => {
            // Consistency with `.get(name)` — both single-value accessors read the expanded
            // view, where a repeated bare key is last-value-wins. `getAll` is the accessor for
            // the "I need every value" case.
            const result = inputs("tag=a&tag=b").only(["tag"]);

            expect(result).toEqual({ tag: "b" });
        });

        test("returns a frozen object — projection is a read-only snapshot", () => {
            // Mutating the result would not affect the underlying
            // searchParams (it's a fresh object), but the freeze
            // makes the read-only contract explicit. Pinning so a
            // refactor that drops the freeze surfaces here.
            const result = inputs("a=1").only(["a"]);

            expect(Object.isFrozen(result)).toBe(true);
        });

        test("returns an empty frozen object when no requested keys exist", () => {
            const result = inputs("x=1").only(["y", "z"]);

            expect(result).toEqual({});
            expect(Object.isFrozen(result)).toBe(true);
        });
    });

    describe("except(names) — projection minus named keys", () => {
        test("returns every key except the named ones", () => {
            const result = inputs("a=1&b=2&c=3").except(["b"]);

            expect(result).toEqual({ a: "1", c: "3" });
        });

        test("excluding an absent key returns the full record", () => {
            // The exclusion set is conceptually a filter — keys not
            // in the record cause no error, they simply don't apply.
            const result = inputs("a=1&b=2").except(["missing"]);

            expect(result).toEqual({ a: "1", b: "2" });
        });

        test("excluding every key returns an empty object", () => {
            const result = inputs("a=1&b=2").except(["a", "b"]);

            expect(result).toEqual({});
        });

        test("for repeated keys, the last value wins (URLSearchParams iteration order)", () => {
            // Pin: `except` iterates the full searchParams entries,
            // which is insertion order with last-value-wins per key.
            // `?tag=a&tag=b` collapses to `{ tag: 'b' }`. Distinct
            // from `.get(name)` (first-wins) and `.getAll(name)`
            // (every value).
            const result = inputs("tag=a&tag=b&other=x").except(["other"]);

            expect(result).toEqual({ tag: "b" });
        });

        test("returns a frozen object", () => {
            const result = inputs("a=1&b=2").except(["b"]);

            expect(Object.isFrozen(result)).toBe(true);
        });
    });

    describe("all() — every key/value as a flat record", () => {
        test("returns every parameter as a flat object", () => {
            const result = inputs("a=1&b=2&c=3").all();

            expect(result).toEqual({ a: "1", b: "2", c: "3" });
        });

        test("collapses repeated keys via last-value-wins", () => {
            // Same iteration contract as `except`. Documented and
            // pinned because the alternative (first-value-wins, or
            // grouping into arrays) would be surprising.
            const result = inputs("tag=a&tag=b&tag=c").all();

            expect(result).toEqual({ tag: "c" });
        });

        test("returns an empty frozen object for an empty query string", () => {
            const result = inputs("").all();

            expect(result).toEqual({});
            expect(Object.isFrozen(result)).toBe(true);
        });

        test("returns a frozen object even when populated", () => {
            const result = inputs("a=1").all();

            expect(Object.isFrozen(result)).toBe(true);
        });
    });

    describe("as(name, validator) — typed coercion", () => {
        // The typed-coercion path is the headline feature: wire-level
        // strings flow through `InputValueCoercer` to align with the
        // validator's expected runtime type, then through a
        // single-field schema to apply the validator's rules.
        // Failure surfaces as `ValidationException` with the same
        // structured per-field error shape the rest of the framework
        // uses, so the existing 422 rendering path applies unchanged.

        describe("happy paths — successful coercion + validation", () => {
            test("v.string() returns the raw query string verbatim", async () => {
                const result = await inputs("q=hello").as("q", v.string());

                expect(result).toBe("hello");
            });

            test("v.number().integer() coerces a numeric string to a number", async () => {
                // The flagship case: `?page=5` arrives as `"5"`, the
                // coercer turns it into `5`, the validator accepts.
                const result = await inputs("page=5").as("page", v.number().integer());

                expect(result).toBe(5);
            });

            test("v.boolean() coerces 'true' to true", async () => {
                const result = await inputs("active=true").as("active", v.boolean());

                expect(result).toBe(true);
            });

            test("v.boolean() coerces 'yes' to true (closed token set)", async () => {
                // Pin that the BooleanField coercion path covers the
                // full token set, not just `true`/`false`.
                const result = await inputs("subscribed=yes").as("subscribed", v.boolean());

                expect(result).toBe(true);
            });

            test("v.boolean() coerces a whitespace-padded token (`?flag=%20true%20`) — matches the number path", async () => {
                // Wire-level padding is forgiven on the query path
                // exactly as it is for numbers (`?n=%205%20` -> 5):
                // " true " trims to a recognised token and coerces to
                // true. No boolean token contains whitespace, so this
                // can never produce a false match.
                const result = await inputs("flag=%20true%20").as("flag", v.boolean());

                expect(result).toBe(true);
            });

            test("v.enum([...]) passes through the string and validates against the allowed values", async () => {
                const result = await inputs("status=draft").as("status", v.enum(["draft", "published"]));

                expect(result).toBe("draft");
            });

            test("v.string().email() accepts a well-formed email", async () => {
                // String chain rules work through `as` because the
                // single-field schema runs the full validator
                // pipeline, not just the type check.
                const result = await inputs("email=foo%40bar.com").as("email", v.string().email());

                expect(result).toBe("foo@bar.com");
            });

            test("for a repeated key, as() validates the FIRST value — consistent with get()", async () => {
                // `?tag=a&tag=b` — `as()` reads through the same
                // first-wins path as `get()`, so the validator sees
                // "a". Pinning the consistency: a reader who uses
                // `getAll()` for repeats and `as()` for a single typed
                // read gets predictable behaviour across both, and a
                // refactor that switched `as` to last-wins would break
                // here.
                const result = await inputs("tag=a&tag=b").as("tag", v.string());

                expect(result).toBe("a");
            });
        });

        describe("optional / nullable handling", () => {
            test("an absent key with an .optional() validator resolves to undefined", async () => {
                // `request.query.as('page', v.number().integer().optional())`
                // is the canonical "give me page if it was supplied"
                // pattern. The validator's `IsOptional` flag widens
                // the return type with `| undefined`.
                const result = await inputs("other=x").as("page", v.number().integer().optional());

                expect(result).toBeUndefined();
            });

            test("an absent key with a required validator throws ValidationException", async () => {
                // The mirror of the optional case: when the
                // validator declares the field required and the key
                // is absent, `as` must throw rather than return
                // anything. Pinned by the "required" message so a
                // future change to the rejection path can't silently
                // pass.
                let caught: unknown = null;
                try
                {
                    await inputs("").as("page", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.page).toBeDefined();
                    expect(caught.errors.page!.join(" ")).toContain("required");
                }
            });

            test("an absent key with a .default() validator resolves to the default", async () => {
                // `.default(value)` is the third presence mode,
                // distinct from `.optional()` (→ undefined) and
                // required (→ throws): an absent key yields the
                // configured default. The return type stays narrow
                // (`number`, not `number | undefined`) because
                // `.default()` sets IsOptional to false.
                const result = await inputs("other=x").as("page", v.number().integer().default(10));

                expect(result).toBe(10);
            });

            test("a present value overrides the .default()", async () => {
                // The default only applies when the key is absent —
                // a supplied value always wins and is still validated.
                const result = await inputs("page=5").as("page", v.number().integer().default(10));

                expect(result).toBe(5);
            });
        });

        describe("failure paths — pinned by error message, not just `.ok === false`", () => {
            // Each case pins the SPECIFIC validator branch that
            // rejected, not just that some validation failed. A test
            // that asserts only `instanceof ValidationException`
            // would silently pass if the empty-string guard changed
            // and the wrong branch fired — pinning the message
            // catches that.

            test("non-numeric query value rejected by the NumberField type check, not by any later rule", async () => {
                // `?page=abc` — coercer can't parse, raw string flows
                // to the validator, type-check rejects with
                // "must be a number". A regression that started
                // returning NaN from the coercer would fail this
                // because the message would shift to a rule failure
                // (e.g. "must be a finite number").
                let caught: unknown = null;
                try
                {
                    await inputs("page=abc").as("page", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.page!.join(" ")).toContain("must be a number");
                }
            });

            test("empty query value (`?page=`) rejected by the NumberField type check, not silently coerced to 0", async () => {
                // The headline regression guard for the empty-string
                // / `Number("") === 0` footgun. Pre-fix this would
                // have silently produced `0` and passed any
                // permissive `v.number()`. The fix routes the empty
                // string to the validator's type check, which
                // rejects with the same "must be a number" message
                // as for `"abc"`.
                let caught: unknown = null;
                try
                {
                    await inputs("page=").as("page", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.page!.join(" ")).toContain("must be a number");
                }
            });

            test("whitespace-only query value (`?page=%20%20`) also rejected, not silently coerced to 0", async () => {
                // Sister canary at the QueryInputs layer for the
                // `Number("   ") === 0` footgun. Pinned separately
                // from the empty-string case because the underlying
                // defence (trimmed-length guard in the coercer)
                // covers both behaviours and a regression that
                // weakened the guard would surface here too.
                let caught: unknown = null;
                try
                {
                    await inputs("page=%20%20%20").as("page", v.number().integer());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.page!.join(" ")).toContain("must be a number");
                }
            });

            test("out-of-range numeric query rejected by the .min(...) rule, with the rule's specific message", async () => {
                // Distinct from the type-check failures above — this
                // pins the rule pipeline. `?page=0` with `.min(1)`
                // should fail with "Must be at least 1", NOT
                // "must be a number".
                let caught: unknown = null;
                try
                {
                    await inputs("page=0").as("page", v.number().integer().min(1));
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.page!.join(" ")).toContain("at least 1");
                }
            });

            test("unrecognised boolean token rejected by the BooleanField type check, not silently coerced", async () => {
                // Mirror of the NumberField empty-string canary: a
                // token outside the closed truthy/falsy set must NOT
                // be coerced to false (or any default). It passes
                // through and the validator rejects.
                let caught: unknown = null;
                try
                {
                    await inputs("active=maybe").as("active", v.boolean());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.active!.join(" ")).toContain("must be a boolean");
                }
            });

            test("invalid email rejected by the EmailRule, not by the StringField type check", async () => {
                // Pins the rule pipeline for the string path —
                // distinct from the type check that would fire on
                // `v.string()` against a non-string value.
                let caught: unknown = null;
                try
                {
                    await inputs("email=not-an-email").as("email", v.string().email());
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
                if (caught instanceof ValidationException)
                {
                    expect(caught.errors.email!.join(" ")).toContain("valid email");
                }
            });

            test("enum value outside the allowed set is rejected", async () => {
                let caught: unknown = null;
                try
                {
                    await inputs("status=archived").as("status", v.enum(["draft", "published"]));
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(ValidationException);
            });
        });

        describe("isolation between sources — `as` on one key never sees another's value", () => {
            test("two simultaneously-validated keys don't leak into each other's coercion", async () => {
                // Defensive pin: the single-field schema is built per
                // call, so two calls on the same query string must
                // produce isolated outcomes.
                const params = inputs("page=5&tag=hello");

                const page = await params.as("page", v.number().integer());
                const tag = await params.as("tag", v.string());

                expect(page).toBe(5);
                expect(tag).toBe("hello");
            });
        });
    });

    describe("tryAs(name, validator) — Result-flavoured coercion", () => {
        // `tryAs` is the non-throwing counterpart to `as`. Mirrors
        // the `tryDateHeader` convention of collapsing "absent" and
        // "validator-permits-null" into `Result.ok(null)` so the
        // caller branches on one shape rather than two.

        test("returns Result.ok(value) on successful coercion + validation", async () => {
            const result = await inputs("page=5").tryAs("page", v.number().integer());

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBe(5);
            }
        });

        test("returns Result.ok(null) for an absent key with an optional validator", async () => {
            // The collapsing rule: when the validator permits absence
            // and the key was absent, the caller sees `null`, not
            // `undefined`. The `tryDateHeader` convention.
            const result = await inputs("other=x").tryAs("page", v.number().integer().optional());

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBeNull();
            }
        });

        test("returns Result.error(ValidationException) on failure — the held error is the real exception", async () => {
            // Pin: the `error` slot holds a `ValidationException`,
            // not a string or a custom error class. This keeps the
            // existing handler dispatch working when the caller
            // reaches for `.unwrap()`.
            const result = await inputs("page=abc").tryAs("page", v.number().integer());

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(ValidationException);
                expect(result.error.errors.page!.join(" ")).toContain("must be a number");
            }
        });

        test("Result.error.unwrap() throws the held ValidationException — the bridge back to the throw path", async () => {
            // Documenting the Result → throw bridge so a caller can
            // collapse a `tryAs` into a throwing call on one line if
            // they decide they didn't want the Result shape after
            // all. Critical because this is the contract that lets
            // `Result` coexist with the framework's exception
            // handler dispatch.
            const result = await inputs("page=abc").tryAs("page", v.number().integer());

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(() => result.unwrap()).toThrow(ValidationException);
            }
        });

        test("a .default(0) resolves through tryAs to Result.ok(0) — not collapsed to null", async () => {
            // Guards the `resolved ?? null` collapse inside tryAs: it
            // uses `??` (nullish), NOT `||` (falsy). A `|| null` here
            // would wrongly turn a legitimate default of `0` into
            // Result.ok(null). The same guard protects `false` and
            // empty-string defaults.
            const result = await inputs("other=x").tryAs("page", v.number().integer().default(0));

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value).toBe(0);
            }
        });
    });

    describe("integration — repeated calls don't corrupt internal state", () => {
        // QueryInputs holds a reference to `URLSearchParams` and
        // performs no internal caching of its own. Pin that
        // sequential calls produce consistent results so a future
        // refactor that added (broken) caching surfaces here.

        test("calling `get` repeatedly produces the same value each time", () => {
            const params = inputs("q=hello");

            expect(params.get("q")).toBe("hello");
            expect(params.get("q")).toBe("hello");
            expect(params.get("q")).toBe("hello");
        });

        test("calling `as` and then `get` does not mutate the underlying searchParams", async () => {
            // Defensive: the single-field schema construction must
            // not write back into the original URLSearchParams.
            const params = inputs("page=5");

            await params.as("page", v.number().integer());

            expect(params.get("page")).toBe("5");
            expect(params.all()).toEqual({ page: "5" });
        });
    });

    describe("prototype safety — projection results never expose inherited members", () => {
        // `query.get`/`has`/`filled` are already safe because they
        // read through `URLSearchParams`, not a plain object. The
        // surface that needs hardening is the objects returned by
        // `all` / `only` / `except`: a caller poking one by an
        // untrusted key (`query.all()[userKey]`) must not receive an
        // `Object.prototype` member for a parameter that was never
        // sent. The projections are built on a null-prototype map so
        // that surface is closed — mirroring `BodyInputs`.

        test("all() / only() / except() return null-prototype objects", () => {
            const params = inputs("a=1&b=2");

            expect(Object.getPrototypeOf(params.all())).toBeNull();
            expect(Object.getPrototypeOf(params.only(["a"]))).toBeNull();
            expect(Object.getPrototypeOf(params.except(["a"]))).toBeNull();
        });

        test("poking a projection by an inherited member name yields undefined, not a function", () => {
            const params = inputs("a=1");

            const all = params.all() as Record<string, unknown>;

            expect(all["toString"]).toBeUndefined();
            expect(all["constructor"]).toBeUndefined();
            expect(all["__proto__"]).toBeUndefined();
        });

        test("only() omits a requested Object.prototype member name (a param that was never sent)", () => {
            // `?a=1` — asking only(["toString"]) must return {}, never
            // a record carrying the inherited function.
            const result = inputs("a=1").only(["toString", "constructor"]);

            expect(result).toEqual({});
        });
    });

    describe("bracket-key expansion (query strings)", () => {
        // The expanded view is the load-bearing behaviour: bracket-notation
        // query keys (`filter[status]`, `sort[]`, `filter[tags][]`) become a
        // nested object / array structure, and the accessors SPLIT across two
        // sources — `get` / `all` / `only` / `except` read the EXPANDED view,
        // while `getAll` / `has` / `filled` (and the typed `as` / `tryAs`) read
        // the RAW flat `URLSearchParams`. These tests pin that split and the
        // 400 surface on a structural-limit breach. They deliberately do NOT
        // re-test the engine's grammar matrix (owned by the BracketKeyExpander
        // suite) — only how QueryInputs presents and splits across it.

        describe("the expanded view — get() / all() return nested structure", () => {
            test("a single nested key (`?filter[status]=active`) expands to a nested object under `filter`", () => {
                const query = inputs("filter[status]=active");

                expect(query.get("filter")).toEqual({ status: "active" });
            });

            test("all() exposes the nested object under its top-level key", () => {
                // The bulk projection reads the same expanded view, so the
                // nesting is visible there too — a caller dumping all() sees
                // structure, not the raw bracket key.
                const query = inputs("filter[status]=active");

                expect(query.all().filter).toEqual({ status: "active" });
            });

            test("an array key (`?sort[]=name&sort[]=date`) expands to a real ordered array", () => {
                // `[]` is the opt-in array syntax. Order follows URL order.
                const query = inputs("sort[]=name&sort[]=date");

                expect(query.get("sort")).toEqual(["name", "date"]);
                expect(Array.isArray(query.get("sort"))).toBe(true);
            });

            test("nested + array (`?filter[tags][]=a&filter[tags][]=b`) expands to an array nested inside an object", () => {
                // Compound case: bracket nesting and the `[]` array cursor
                // combine. `filter` is an object whose `tags` is an array.
                const query = inputs("filter[tags][]=a&filter[tags][]=b");

                expect(query.get("filter")).toEqual({ tags: ["a", "b"] });
            });
        });

        describe("the accessor split — expanded readers vs raw readers", () => {
            // The single most important contract of this feature: which
            // accessors see nesting and which never do. A regression that
            // routed `getAll` through the expanded view (or `get` through the
            // raw params) would break userland that relies on the split.

            test("for a repeated bare key, getAll() reads RAW (every occurrence) while get() reads EXPANDED (last-wins)", () => {
                // `?tag=a&tag=b` — the raw side preserves both occurrences; the
                // expanded side collapses last-value-wins because arrays are
                // opt-in via `tag[]`, never implicit for a repeated bare key.
                const query = inputs("tag=a&tag=b");

                expect(query.getAll("tag")).toEqual(["a", "b"]);
                expect(query.get("tag")).toBe("b");
            });

            test("for a bracket key, has()/getAll() see the RAW bracket key, while get() on the raw key is null and the expanded parent holds the value", () => {
                // `?filter[status]=active`. The raw flat params still contain a
                // literal key named `filter[status]` — `has` and `getAll` find
                // it verbatim. But `get("filter[status]")` reads the EXPANDED
                // view, where no such top-level key exists (it became
                // `filter.status`), so it is null; the structure lives under
                // `get("filter")`.
                const query = inputs("filter[status]=active");

                expect(query.has("filter[status]")).toBe(true);
                expect(query.getAll("filter[status]")).toEqual(["active"]);
                expect(query.get("filter[status]")).toBeNull();
                expect(query.get("filter")).toEqual({ status: "active" });
            });

            test("only() projects the EXPANDED nested value for a bracket key", () => {
                // `only(["filter"])` reaches into the expanded view, so the
                // projected value is the nested object — not a flat string.
                const query = inputs("filter[status]=active");

                expect(query.only(["filter"])).toEqual({ filter: { status: "active" } });
            });

            test("filled() reads the RAW bracket key, unaffected by expansion", () => {
                // `filled` is a raw-side emptiness check. The literal
                // `filter[status]` key carries a non-empty value, so it is
                // filled — expansion does not change that answer.
                const query = inputs("filter[status]=active");

                expect(query.filled("filter[status]")).toBe(true);
            });
        });

        describe("memoisation — the expanded view is built once", () => {
            test("all() called twice returns the SAME frozen object reference", () => {
                // The expanded view is cached on first access and frozen, so
                // repeated reads are cheap and stable. A regression that
                // rebuilt the view per call would return a fresh object each
                // time and fail the identity check.
                const query = inputs("filter[status]=active&sort[]=name");

                const first = query.all();
                const second = query.all();

                expect(second).toBe(first);
                expect(Object.isFrozen(first)).toBe(true);
            });
        });

        describe("deep immutability — the expanded view is frozen at every depth", () => {
            test("nested objects and arrays in the expanded view are frozen, not just the top level", () => {
                // `Object.freeze` is shallow, but the expander produces nested
                // containers — so the view is deep-frozen for the "read-only
                // snapshot" contract to hold below the first level.
                const query = inputs("filter[status]=active&tags[]=x&tags[]=y");
                const view = query.all();

                expect(Object.isFrozen(view)).toBe(true);
                expect(Object.isFrozen(view.filter)).toBe(true);
                expect(Object.isFrozen(view.tags)).toBe(true);
            });

            test("Regression: a nested value on the shared, memoised view cannot be mutated, so a later read is never corrupted", () => {
                // Before the deep freeze, `all().filter.status = 'x'` silently
                // mutated the cached nested object, and a later `get('filter')` in
                // the same request observed the corruption. The deep freeze makes
                // that write throw under strict mode and leaves the view intact.
                const query = inputs("filter[status]=active");
                const view = query.all();

                expect(() => { (view.filter as Record<string, string>).status = "mutated"; }).toThrow(TypeError);
                expect(query.get("filter")).toEqual({ status: "active" });
            });
        });

        describe("QueryValue runtime shape — a typeof check distinguishes flat from nested", () => {
            test("a flat key yields a string; a bracket key yields a non-null object — distinguishable at runtime", () => {
                // `get(...)` returns `QueryValue | null` = string | array |
                // object | null. The recursive union is only useful if a
                // caller can narrow it — pin that `typeof` cleanly separates a
                // flat scalar from a nested container.
                const query = inputs("q=hello&filter[status]=active");

                const flat = query.get("q");
                const nested = query.get("filter");

                expect(typeof flat).toBe("string");
                expect(flat).toBe("hello");

                expect(typeof nested).toBe("object");
                expect(nested).not.toBeNull();
                expect(nested).toEqual({ status: "active" });
            });
        });

        describe("structural-limit breach surfaces as a 400 MalformedInputException", () => {
            // The expander enforces DoS guards (maxDepth / maxFields). A breach
            // must not leak the raw KeyExpansionError to userland — it is
            // translated to a 400 MalformedInputException naming the `query`
            // surface. Query accessors are SYNC, so the expanded-view build
            // happens on first access and THROWS (it does not reject).

            function expandingQuery(queryString: string): QueryInputs
            {
                // A tight-limit expander so a modest key trips the depth guard.
                // `a[b][c]` is 3 segments; maxDepth 2 rejects it.
                return new QueryInputs(
                    new URLSearchParams(queryString),
                    new BracketKeyExpander({ maxDepth: 2 })
                );
            }

            test("get() on an over-deep key throws MalformedInputException with status 400, code 'malformed_input', message naming 'query' — not a bare KeyExpansionError", () => {
                // Pin the full surface, not just "it threw": the SPECIFIC
                // exception class, the 400 status, the stable `code`, and the
                // surface word. A regression that let the raw KeyExpansionError
                // escape (wrong class, no status/code) or named the wrong
                // surface would fail here. `a[b][c]` = 3 segments > maxDepth 2.
                const query = expandingQuery("a[b][c]=x");

                let caught: unknown = null;
                try
                {
                    query.get("a");
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(MalformedInputException);
                if (caught instanceof MalformedInputException)
                {
                    expect(caught.statusCode).toBe(400);
                    expect(caught.code).toBe("malformed_input");
                    expect(caught.message).toContain("query");
                    // The engine error is preserved for diagnostics, never leaked
                    // to the response body — confirm the cause chain is intact.
                    expect(caught.cause).toBeInstanceOf(KeyExpansionError);
                }
            });

            test("all() on an over-deep key throws the same MalformedInputException (the breach surfaces on whichever expanded accessor is hit first)", () => {
                // Same breach via a different expanded accessor — the view is
                // built lazily, so any of get/all/only/except is the trigger.
                const query = expandingQuery("a[b][c]=x");

                let caught: unknown = null;
                try
                {
                    query.all();
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(MalformedInputException);
                if (caught instanceof MalformedInputException)
                {
                    expect(caught.statusCode).toBe(400);
                    expect(caught.code).toBe("malformed_input");
                }
            });

            test("a raw-only accessor (getAll) does NOT trigger expansion and so never throws on a breach", () => {
                // The breach lives in the expanded view. `getAll` reads the raw
                // flat params and never builds that view, so an over-deep key
                // is returned verbatim as a raw string rather than throwing.
                // This pins that the raw side stays usable even when the
                // expanded side would reject — and that the 400 is exclusively
                // an expanded-view concern.
                const query = expandingQuery("a[b][c]=x");

                expect(() => query.getAll("a[b][c]")).not.toThrow();
                expect(query.getAll("a[b][c]")).toEqual(["x"]);
            });
        });
    });
});
