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
    });
});
