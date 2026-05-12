import { describe, expect, test } from "bun:test";

import { ErrorBag } from "@voltis/modules/Validation/ErrorBag";

describe("ErrorBag", () => {
    describe("add and basic accessors", () => {
        test("a freshly constructed bag is empty and reports zero count", () => {
            const bag = new ErrorBag();

            expect(bag.isEmpty()).toBe(true);
            expect(bag.count()).toBe(0);
            expect(bag.has("name")).toBe(false);
        });

        test("adding a single message exposes it on `first()`, `all()`, and `has()`", () => {
            const bag = new ErrorBag();
            bag.add("name", "Must be at least 2 characters.");

            expect(bag.isEmpty()).toBe(false);
            expect(bag.count()).toBe(1);
            expect(bag.has("name")).toBe(true);
            expect(bag.first()).toEqual({ name: "Must be at least 2 characters." });
            expect(bag.all()).toEqual({ name: ["Must be at least 2 characters."] });
        });

        test("adding multiple messages to the same field preserves order, and `first()` returns the earliest", () => {
            const bag = new ErrorBag();
            bag.add("password", "Must be at least 8 characters.");
            bag.add("password", "Must contain a number.");

            expect(bag.count()).toBe(2);
            expect(bag.first()).toEqual({ password: "Must be at least 8 characters." });
            expect(bag.all()).toEqual({
                password: ["Must be at least 8 characters.", "Must contain a number."],
            });
        });
    });

    describe("hasErrorAtOrUnder — subtree-presence check", () => {
        // Performance contract: subtree-owning validators (e.g.
        // `ArrayField`) ask this question to decide whether a clean
        // run of their own rules can be attributed to fresh failure
        // or carried-over state. The previous implementation lived on
        // `ArrayField` and went through `errors.all()`, which clones
        // every message array just to peek at the keys. The method
        // promoted to `ErrorBag` iterates `Map.keys()` directly with
        // short-circuit semantics — zero allocations, exact-match
        // first so the typical "no errors yet" path settles in O(1).

        test("returns false for a freshly constructed bag", () => {
            const bag = new ErrorBag();

            expect(bag.hasErrorAtOrUnder("tags")).toBe(false);
        });

        test("returns true when an error exists at the exact path", () => {
            const bag = new ErrorBag();
            bag.add("tags", "Must have at least 1 item.");

            expect(bag.hasErrorAtOrUnder("tags")).toBe(true);
        });

        test("returns true when an error exists at a single-level descendant", () => {
            // The canonical ArrayField case — an indexed item error
            // under the array's own path.
            const bag = new ErrorBag();
            bag.add("tags.0", "Must be at least 2 characters.");

            expect(bag.hasErrorAtOrUnder("tags")).toBe(true);
        });

        test("returns true when an error exists at a deeply nested descendant", () => {
            // Pins the prefix-walk for paths several levels below the
            // queried subtree root.
            const bag = new ErrorBag();
            bag.add("events.0.attendees.0.email", "Must be a valid email address.");

            expect(bag.hasErrorAtOrUnder("events")).toBe(true);
            expect(bag.hasErrorAtOrUnder("events.0")).toBe(true);
            expect(bag.hasErrorAtOrUnder("events.0.attendees")).toBe(true);
            expect(bag.hasErrorAtOrUnder("events.0.attendees.0")).toBe(true);
        });

        test("returns false when errors exist outside the queried subtree", () => {
            // Sibling and parent paths are not under the query — the
            // prefix-walk must NOT false-positive on string-prefix
            // matches that aren't actual subtree descendants.
            const bag = new ErrorBag();
            bag.add("name", "Required.");
            bag.add("address.line1", "Required.");

            expect(bag.hasErrorAtOrUnder("tags")).toBe(false);
            expect(bag.hasErrorAtOrUnder("addr")).toBe(false);
        });

        test("does not false-positive on string-prefix collisions that aren't path descendants", () => {
            // `"tags"` is a string prefix of `"tagsExtra"`, but
            // `"tagsExtra"` is NOT a descendant of `"tags"` in the
            // dot-notation tree. The check appends `.` to the query
            // before scanning so this case is correctly rejected.
            const bag = new ErrorBag();
            bag.add("tagsExtra", "Required.");

            expect(bag.hasErrorAtOrUnder("tags")).toBe(false);
        });

        test("the exact-path short-circuit makes the common 'has(path)' case O(1) without scanning", () => {
            // Behavioural pin rather than a benchmark: an error at the
            // EXACT queried path must be reported as present even when
            // many unrelated error keys exist in the bag. The
            // exact-match branch fires before any iteration over
            // `Map.keys()`, so the answer is independent of bag size.
            const bag = new ErrorBag();
            for (let i = 0; i < 100; i++)
            {
                bag.add(`other.${i}`, "noise");
            }
            bag.add("tags", "Required.");

            expect(bag.hasErrorAtOrUnder("tags")).toBe(true);
        });

        test("removed messages no longer satisfy the check (consistent with the Map's state)", () => {
            // ErrorBag doesn't expose a remove operation today, but
            // `merge` could in principle reset state. Verify the
            // method tracks the live Map rather than caching results.
            const bagOne = new ErrorBag();
            bagOne.add("tags.0", "Must be at least 2 characters.");

            const bagTwo = new ErrorBag();
            bagTwo.merge(bagOne);

            expect(bagTwo.hasErrorAtOrUnder("tags")).toBe(true);
        });
    });

    describe("nested view", () => {
        test("dot-notation field paths produce nested objects whose leaves are the message arrays", () => {
            // This is the shape frontends actually need for inline form-field
            // error rendering.
            const bag = new ErrorBag();
            bag.add("address.postcode", "Must be a valid UK postcode.");
            bag.add("address.line1", "This field is required.");
            bag.add("name", "Must be a string.");

            expect(bag.nested()).toEqual({
                name: ["Must be a string."],
                address: {
                    postcode: ["Must be a valid UK postcode."],
                    line1: ["This field is required."],
                },
            });
        });

        test("a deeply nested path collapses each segment into its own object level", () => {
            const bag = new ErrorBag();
            bag.add("user.profile.contact.email", "Must be a valid email address.");

            expect(bag.nested()).toEqual({
                user: {
                    profile: {
                        contact: {
                            email: ["Must be a valid email address."],
                        },
                    },
                },
            });
        });
    });

    describe("merge", () => {
        test("merging another bag concatenates messages per field without losing existing entries", () => {
            const left = new ErrorBag();
            left.add("name", "Must be a string.");
            left.add("email", "Must be a valid email address.");

            const right = new ErrorBag();
            right.add("name", "Must be at least 2 characters.");
            right.add("age", "Must be a number.");

            left.merge(right);

            expect(left.all()).toEqual({
                name: ["Must be a string.", "Must be at least 2 characters."],
                email: ["Must be a valid email address."],
                age: ["Must be a number."],
            });
        });
    });

    describe("nested view: leaf-and-prefix collisions", () => {
        // Regression: previously `placeNested` would silently discard
        // either the leaf messages OR the child branch when the same
        // path was simultaneously a leaf and a prefix — depending on
        // the order of `add()` calls, one side won and the other
        // disappeared from `nested()`. Both halves must now be
        // preserved under the reserved `_errors` key inside the
        // prefix's inner object. The flat `all()` / `first()` views
        // were unaffected (they read straight from the internal Map).

        test("leaf added BEFORE child preserves both under `_errors`", () => {
            const bag = new ErrorBag();
            bag.add("address", "Whole-shape error on the address.");
            bag.add("address.line1", "Line 1 is required.");

            expect(bag.nested()).toEqual({
                address: {
                    _errors: ["Whole-shape error on the address."],
                    line1:   ["Line 1 is required."],
                },
            });
        });

        test("child added BEFORE leaf preserves both under `_errors` (reverse insertion order)", () => {
            const bag = new ErrorBag();
            bag.add("address.line1", "Line 1 is required.");
            bag.add("address", "Whole-shape error on the address.");

            expect(bag.nested()).toEqual({
                address: {
                    line1:   ["Line 1 is required."],
                    _errors: ["Whole-shape error on the address."],
                },
            });
        });

        test("collision at a deeply nested intermediate path preserves the intermediate leaf", () => {
            // `a.b` is both a leaf (its own messages) and a prefix
            // (`a.b.c` lives under it). The `a.b` messages must end
            // up under `a.b._errors` so the `a.b.c` branch isn't
            // overwritten.
            const bag = new ErrorBag();
            bag.add("a.b", "Mid-level error.");
            bag.add("a.b.c", "Leaf error.");

            expect(bag.nested()).toEqual({
                a: {
                    b: {
                        _errors: ["Mid-level error."],
                        c:       ["Leaf error."],
                    },
                },
            });
        });

        test("`all()` and `first()` still return flat shapes — the `_errors` key only appears in `nested()`", () => {
            // The flat views read directly from the internal Map and
            // shouldn't be affected by the nested-view fix.
            const bag = new ErrorBag();
            bag.add("address", "Whole-shape error.");
            bag.add("address.line1", "Child error.");

            expect(bag.all()).toEqual({
                "address":       ["Whole-shape error."],
                "address.line1": ["Child error."],
            });
            expect(bag.first()).toEqual({
                "address":       "Whole-shape error.",
                "address.line1": "Child error.",
            });
        });

        test("a leaf with multiple messages is preserved as an array under `_errors` when a child is added", () => {
            // The existing tests use a single message at the
            // colliding leaf. This pins the multi-message case: the
            // leaf's full array must move into `_errors` intact, not
            // get truncated to the first message.
            const bag = new ErrorBag();
            bag.add("address", "First whole-shape error.");
            bag.add("address", "Second whole-shape error.");
            bag.add("address.line1", "Child error.");

            expect(bag.nested()).toEqual({
                address: {
                    _errors: ["First whole-shape error.", "Second whole-shape error."],
                    line1:   ["Child error."],
                },
            });
        });

        test("when the prefix object is already created, adding leaf messages folds them into existing `_errors` correctly", () => {
            // Inverse of the multi-message-leaf case: child added
            // first creates the inner object, then multiple leaf
            // messages added later must each be appended to the
            // `_errors` array rather than overwriting it.
            const bag = new ErrorBag();
            bag.add("address.line1", "Child error.");
            bag.add("address", "First whole-shape error.");
            bag.add("address", "Second whole-shape error.");

            expect(bag.nested()).toEqual({
                address: {
                    line1:   ["Child error."],
                    _errors: ["First whole-shape error.", "Second whole-shape error."],
                },
            });
        });

        test("collisions at multiple levels of the same path stack correctly (every intermediate leaf preserved)", () => {
            // The most stressful arrangement: `a`, `a.b`, AND `a.b.c`
            // each have their own messages, so every intermediate node
            // in the walk is simultaneously a leaf and a prefix.
            // Every level's messages must end up under its own
            // `_errors` key without any layer overwriting another.
            const bag = new ErrorBag();
            bag.add("a",     "Top-level error.");
            bag.add("a.b",   "Mid-level error.");
            bag.add("a.b.c", "Leaf error.");

            expect(bag.nested()).toEqual({
                a: {
                    _errors: ["Top-level error."],
                    b: {
                        _errors: ["Mid-level error."],
                        c:       ["Leaf error."],
                    },
                },
            });
        });

        test("multiple sibling children under a collision-prefix all coexist alongside the prefix's `_errors`", () => {
            // The existing tests have ONE child under the colliding
            // prefix. This pins that several siblings can be added
            // and none of them displace the `_errors` slot — i.e. the
            // promotion-to-prefix-object on first child doesn't
            // prevent later children from landing in the same node.
            const bag = new ErrorBag();
            bag.add("address",         "Whole-shape error.");
            bag.add("address.line1",   "Line 1 error.");
            bag.add("address.postcode", "Postcode error.");
            bag.add("address.city",    "City error.");

            expect(bag.nested()).toEqual({
                address: {
                    _errors:  ["Whole-shape error."],
                    line1:    ["Line 1 error."],
                    postcode: ["Postcode error."],
                    city:     ["City error."],
                },
            });
        });
    });

    describe("prototype-safety: null-prototype accumulators in nested()", () => {
        // `placeNested` walks dot-notation segments and uses each
        // segment as a bracket index against an accumulator object.
        // If the accumulator carried Object.prototype's keys, two
        // separate bugs were reachable:
        //
        //  1. A segment of `"__proto__"` or `"constructor"` would
        //     trigger the corresponding setter rather than producing
        //     a plain dictionary key, silently rewriting the
        //     prototype of the accumulator and effectively dropping
        //     the message on JSON serialisation.
        //
        //  2. Inherited methods (`toString`, `hasOwnProperty`, ...)
        //     read as defined values on a `{}` cursor, so the
        //     descent loop's `next === undefined` check would fall
        //     through to the "existing object" branch — leaving
        //     `cursor` pointing at a Function from Object.prototype
        //     and subsequent assignments leaking onto a global.
        //
        // The fix builds every accumulator via `Object.create(null)`.
        // These tests exhaust the hazardous keys so the contract is
        // pinned regardless of future refactors.

        test("a field literally named `__proto__` lands as a plain key, not a prototype mutation", () => {
            const bag = new ErrorBag();
            bag.add("__proto__", "Author named a field literally __proto__.");

            const result = bag.nested();

            expect(Object.getPrototypeOf(result)).toBe(null);
            expect(result["__proto__"]).toEqual(["Author named a field literally __proto__."]);
        });

        test("a nested path through `__proto__` does not pollute or vanish", () => {
            const bag = new ErrorBag();
            bag.add("__proto__.evil", "Should land at __proto__.evil, not on the global prototype.");

            const result = bag.nested();

            // The intermediate accumulator under `__proto__` is the
            // null-prototype dictionary `{ evil: [...] }`. If it had
            // been `{}`, the assignment `cursor["__proto__"] = ...`
            // would have replaced `cursor`'s prototype instead of
            // setting a key, and the messages would have been lost
            // from the JSON shape entirely.
            const proto = result["__proto__"] as Record<string, string[]>;
            expect(proto).toBeDefined();
            expect(proto["evil"]).toEqual(["Should land at __proto__.evil, not on the global prototype."]);

            // Global prototype untouched.
            expect(({} as Record<string, unknown>)["evil"]).toBeUndefined();
        });

        test("a field literally named `toString` doesn't collide with Object.prototype.toString during descent", () => {
            // Before the fix, the descent loop read
            // `cursor["toString"]` and got `Object.prototype.toString`,
            // a function — neither `undefined` nor an Array. The loop
            // then fell into the "existing nested object" branch and
            // pointed `cursor` at the global toString function for
            // subsequent assignments. With null-prototype accumulators
            // the bracket read returns `undefined`, and a fresh
            // dictionary is created at the correct position.
            const bag = new ErrorBag();
            bag.add("toString.message", "Nested key under a toString prefix.");

            const result = bag.nested();
            const toStringNode = result["toString"] as Record<string, string[]>;

            expect(toStringNode).toBeDefined();
            expect(toStringNode["message"]).toEqual(["Nested key under a toString prefix."]);

            // The real Object.prototype.toString must still be the
            // unmodified function — no error array sneaked onto it.
            expect(typeof Object.prototype.toString).toBe("function");
        });

        test("a field literally named `hasOwnProperty` survives the descent without aliasing the inherited method", () => {
            const bag = new ErrorBag();
            bag.add("hasOwnProperty.inner", "Nested key under a hasOwnProperty prefix.");

            const result = bag.nested();
            const node = result["hasOwnProperty"] as Record<string, string[]>;

            expect(node).toBeDefined();
            expect(node["inner"]).toEqual(["Nested key under a hasOwnProperty prefix."]);
        });
    });

    describe("prototype-safety: null-prototype accumulators in first() and all()", () => {
        // `first()` and `all()` use the full dot-notation path as a
        // flat key. The hazardous case is therefore a single
        // segment-as-whole-path collision — a field literally
        // named `"__proto__"` produces `output["__proto__"] = ...`,
        // which on a regular `{}` triggers the prototype setter and
        // drops the message on JSON serialisation. Same
        // null-prototype hardening as nested() covers the flat
        // outputs too — these tests pin the contract end-to-end so
        // the 422 response payload built from `all()` can never
        // silently lose a message because of a hazardous field name.

        test("first() preserves a `__proto__` field as a plain key without mutating the dictionary's prototype", () => {
            const bag = new ErrorBag();
            bag.add("__proto__", "Author named a field literally __proto__.");
            bag.add("normal",    "An ordinary field error.");

            const result = bag.first();

            expect(Object.getPrototypeOf(result)).toBe(null);
            expect(result["__proto__"]).toBe("Author named a field literally __proto__.");
            expect(result["normal"]).toBe("An ordinary field error.");

            // The message survives a JSON round-trip — pre-fix the
            // setter would have hidden it from the serialised shape.
            const roundTripped = JSON.parse(JSON.stringify(result)) as Record<string, string>;
            expect(roundTripped["__proto__"]).toBe("Author named a field literally __proto__.");
        });

        test("all() preserves a `__proto__` field as a plain key without mutating the dictionary's prototype", () => {
            // `all()` is the payload that `ValidationException`
            // carries to the 422 response. If a hazardous field name
            // erased the message here, the API caller would see an
            // empty `errors` object even though the validation
            // failed — a real footgun. The null-prototype guarantee
            // is end-to-end: the message survives, and the
            // dictionary stays JSON-safe.
            const bag = new ErrorBag();
            bag.add("__proto__", "First proto error.");
            bag.add("__proto__", "Second proto error.");
            bag.add("normal",    "Ordinary error.");

            const result = bag.all();

            expect(Object.getPrototypeOf(result)).toBe(null);
            expect(result["__proto__"]).toEqual(["First proto error.", "Second proto error."]);
            expect(result["normal"]).toEqual(["Ordinary error."]);

            const roundTripped = JSON.parse(JSON.stringify(result)) as Record<string, string[]>;
            expect(roundTripped["__proto__"]).toEqual(["First proto error.", "Second proto error."]);
        });

        test("first() and all() leave Object.prototype untouched even when a `__proto__` field is added", () => {
            const bag = new ErrorBag();
            bag.add("__proto__", "Should not pollute globals.");

            bag.first();
            bag.all();

            // A fresh, unrelated object must not have inherited
            // anything from the bag's processing.
            const probe = {} as Record<string, unknown>;
            expect(probe["__proto__"]).toBe(Object.prototype);
            // No `"evil"`-style leak — neither output mutates the
            // shared prototype chain.
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, "Should not pollute globals.")).toBe(false);
        });
    });
});
