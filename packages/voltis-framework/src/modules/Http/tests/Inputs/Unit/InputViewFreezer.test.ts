import { describe, expect, test } from "bun:test";
import { InputViewFreezer } from "#voltis/modules/Http/Inputs/InputViewFreezer";

// InputViewFreezer deep-freezes a parsed input view so the per-request, memoised
// structure cannot be mutated after it is built and shared. These tests pin the
// two halves of its contract: every plain container is frozen at every depth, and
// opaque leaves (File / Date / class instances) are left as the shared references
// they are. A shallow `Object.freeze` would pass the top-level checks but fail
// every nested one.

describe("InputViewFreezer", () =>
{
    describe("plain objects and arrays are frozen at every depth", () =>
    {
        test("a nested object is frozen at the root AND at every nested level", () =>
        {
            const view = InputViewFreezer.freeze({ user: { address: { city: "London" } } });

            expect(Object.isFrozen(view)).toBe(true);
            expect(Object.isFrozen(view.user)).toBe(true);
            expect(Object.isFrozen(view.user.address)).toBe(true);
        });

        test("arrays are frozen — including arrays of objects and nested arrays", () =>
        {
            const view = InputViewFreezer.freeze({
                tags: ["a", "b"],
                items: [{ sku: "X" }],
                grid: [["r0c0"]],
            });

            expect(Object.isFrozen(view.tags)).toBe(true);
            expect(Object.isFrozen(view.items)).toBe(true);
            expect(Object.isFrozen(view.items[0])).toBe(true);
            expect(Object.isFrozen(view.grid)).toBe(true);
            expect(Object.isFrozen(view.grid[0])).toBe(true);
        });

        test("null-prototype containers (the bracket-key expander's shape) are frozen at every depth", () =>
        {
            // The expander builds `Object.create(null)` containers, not plain `{}`.
            // The freezer must treat those as containers too — a check that only
            // matched `Object.prototype` objects would leave them mutable.
            const root = Object.create(null) as Record<string, unknown>;
            const child = Object.create(null) as Record<string, unknown>;
            child.city = "London";
            root.user = child;

            InputViewFreezer.freeze(root);

            expect(Object.isFrozen(root)).toBe(true);
            expect(Object.isFrozen(root.user)).toBe(true);
        });

        test("a frozen nested value rejects mutation under strict mode, rather than silently accepting it", () =>
        {
            const view = InputViewFreezer.freeze({ filter: { status: "active" } });

            expect(() => { (view.filter as Record<string, string>).status = "mutated"; }).toThrow(TypeError);
            expect(view.filter.status).toBe("active");
        });
    });

    describe("opaque leaves are never frozen — they are shared references the view does not own", () =>
    {
        test("a File value passes through untouched: its container is frozen, the File itself is not", () =>
        {
            // The same File is reachable via `request.formData()`, so freezing it
            // would mutate a shared, externally-owned reference. The container
            // around it is still frozen, so the structure is immutable while the
            // leaf is left exactly as received.
            const file = new File(["data"], "avatar.png");
            const view = InputViewFreezer.freeze({ profile: { avatar: file }, uploads: [file] });

            expect(Object.isFrozen(view.profile)).toBe(true);
            expect(Object.isFrozen(view.uploads)).toBe(true);
            expect(view.profile.avatar).toBe(file);
            expect(Object.isFrozen(view.profile.avatar)).toBe(false);
            expect(Object.isFrozen(view.uploads[0])).toBe(false);
        });

        test("a Date and a class instance are left unfrozen — only plain objects and arrays are frozen", () =>
        {
            class Widget
            {
                public count: number = 1;
            }

            const date = new Date(0);
            const widget = new Widget();
            const view = InputViewFreezer.freeze({ when: date, widget: widget });

            expect(Object.isFrozen(view)).toBe(true);
            expect(Object.isFrozen(view.when)).toBe(false);
            expect(Object.isFrozen(view.widget)).toBe(false);
        });
    });

    describe("returns the same reference, and leaves primitives alone", () =>
    {
        test("the same object reference is returned — frozen in place, never cloned", () =>
        {
            const view = { a: 1 };

            expect(InputViewFreezer.freeze(view)).toBe(view);
        });

        test("a primitive root is returned unchanged (a string or number cannot be frozen)", () =>
        {
            expect(InputViewFreezer.freeze("hello")).toBe("hello");
            expect(InputViewFreezer.freeze(42)).toBe(42);
            expect(InputViewFreezer.freeze(null)).toBe(null);
        });

        test("an empty object and an empty array are frozen", () =>
        {
            expect(Object.isFrozen(InputViewFreezer.freeze({}))).toBe(true);
            expect(Object.isFrozen(InputViewFreezer.freeze([]))).toBe(true);
        });
    });
});

describe("InputViewFreezer — any depth, and containers frozen by other code", () =>
{
    // Regression: the recursive freeze overflowed the call stack on a body nested
    // 100,000 deep, which JSON.parse reads, and the request answered 500.
    test("a view nested 100,000 deep is frozen at every level without overflowing the call stack", () =>
    {
        const view = InputViewFreezer.freeze(JSON.parse(`${"[".repeat(100_000)}${"]".repeat(100_000)}`) as unknown);
        let level: unknown = view;
        let levelsFrozen = 0;

        while (Array.isArray(level))
        {
            levelsFrozen += Object.isFrozen(level) ? 1 : 0;
            level = level[0];
        }

        expect(levelsFrozen).toBe(100_000);
    });

    test("a container another transform froze shallowly still has its children frozen", () =>
    {
        const view = Object.freeze({ user: { role: "member" } });

        InputViewFreezer.freeze(view);

        expect(Object.isFrozen(view.user)).toBe(true);
    });

    test("a container reached twice, or a view that holds itself, is frozen and the walk ends", () =>
    {
        const shared = { label: "x" };
        const looped: Record<string, unknown> = { first: shared, second: shared };

        looped["self"] = looped;

        InputViewFreezer.freeze(looped);

        expect(Object.isFrozen(looped)).toBe(true);
        expect(Object.isFrozen(shared)).toBe(true);
    });
});
