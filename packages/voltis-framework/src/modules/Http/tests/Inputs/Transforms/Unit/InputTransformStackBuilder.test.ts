import { describe, expect, test } from "bun:test";
import { InputTransformGlobalRegistry } from "@voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { InputTransformStackBuilder } from "@voltis/modules/Http/Inputs/Transforms/InputTransformStackBuilder";
import type {
    InputTransform,
    InputTransformReference,
} from "@voltis/modules/Http/Inputs/Transforms/InputTransform";

// ---------------------------------------------------------------------------
// Dummy transforms — the builder filters by class-reference identity only and
// never invokes apply(). These supply distinct references to register and
// exclude; apply() is an identity passthrough to satisfy the contract.
// ---------------------------------------------------------------------------

class TrimTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

class EmptyToNullTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

class UppercaseTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

// A transform reference never added to the registry — used to prove that
// excluding something that was never registered is a no-op.
class UnregisteredTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

function registryWith(...references: InputTransformReference[]): InputTransformGlobalRegistry
{
    const registry = new InputTransformGlobalRegistry();
    registry.registerInputTransforms(...references);

    return registry;
}

describe("InputTransformStackBuilder", () => {
    describe("buildGlobalTransformStack — no exclusions", () => {
        test("returns every registered transform in registry order when no exclusions are given", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform, UppercaseTransform);

            const stack = builder.buildGlobalTransformStack(registry);

            expect(stack).toEqual([TrimTransform, EmptyToNullTransform, UppercaseTransform]);
        });

        test("an explicitly empty exclusions array behaves identically to omitting it", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform);

            const stack = builder.buildGlobalTransformStack(registry, []);

            expect(stack).toEqual([TrimTransform, EmptyToNullTransform]);
        });

        test("an empty registry with no exclusions yields an empty stack", () => {
            const builder = new InputTransformStackBuilder();
            const registry = new InputTransformGlobalRegistry();

            expect(builder.buildGlobalTransformStack(registry)).toEqual([]);
        });

        test("the returned stack is a fresh array, not the registry's own list, so callers cannot corrupt registry state", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform);

            const stack = builder.buildGlobalTransformStack(registry);
            stack.push(UppercaseTransform);

            // Mutating the produced stack must not leak back into the registry —
            // the no-exclusions fast path returns `[...registry.transforms]`.
            expect(registry.transforms).toEqual([TrimTransform, EmptyToNullTransform]);
        });
    });

    describe("buildGlobalTransformStack — with exclusions", () => {
        test("filters out an excluded transform by class-reference identity", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform, UppercaseTransform);

            const stack = builder.buildGlobalTransformStack(registry, [EmptyToNullTransform]);

            expect(stack).toEqual([TrimTransform, UppercaseTransform]);
        });

        test("preserves the order of the survivors after a middle transform is removed", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform, UppercaseTransform);

            const stack = builder.buildGlobalTransformStack(registry, [EmptyToNullTransform]);

            // Excluding the middle entry must not reorder the remaining two —
            // apply order is load-bearing, so survivor order is pinned exactly.
            expect(stack[0]).toBe(TrimTransform);
            expect(stack[1]).toBe(UppercaseTransform);
        });

        test("filters multiple excluded transforms in one pass", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform, UppercaseTransform);

            const stack = builder.buildGlobalTransformStack(registry, [TrimTransform, UppercaseTransform]);

            expect(stack).toEqual([EmptyToNullTransform]);
        });

        test("excluding a transform that was never registered is a no-op", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform);

            const stack = builder.buildGlobalTransformStack(registry, [UnregisteredTransform]);

            expect(stack).toEqual([TrimTransform, EmptyToNullTransform]);
        });

        test("a mix of registered and unregistered exclusions removes only the registered ones", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform, UppercaseTransform);

            const stack = builder.buildGlobalTransformStack(registry, [UnregisteredTransform, EmptyToNullTransform]);

            expect(stack).toEqual([TrimTransform, UppercaseTransform]);
        });

        test("excluding every registered transform yields an empty stack", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform, UppercaseTransform);

            const stack = builder.buildGlobalTransformStack(
                registry,
                [TrimTransform, EmptyToNullTransform, UppercaseTransform]
            );

            expect(stack).toEqual([]);
        });

        test("exclusions against an empty registry produce an empty stack", () => {
            const builder = new InputTransformStackBuilder();
            const registry = new InputTransformGlobalRegistry();

            expect(builder.buildGlobalTransformStack(registry, [TrimTransform])).toEqual([]);
        });
    });

    describe("buildGlobalTransformStack — duplicate registrations under exclusion", () => {
        test("excluding a duplicated transform removes EVERY occurrence of it (Set membership, not first-match)", () => {
            const builder = new InputTransformStackBuilder();
            // TrimTransform is registered twice; the exclusion Set matches by
            // identity, so both copies must be dropped, not just the first.
            const registry = registryWith(TrimTransform, EmptyToNullTransform, TrimTransform);

            const stack = builder.buildGlobalTransformStack(registry, [TrimTransform]);

            expect(stack).toEqual([EmptyToNullTransform]);
        });

        test("a duplicated transform that is NOT excluded keeps both of its occurrences", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform, EmptyToNullTransform, TrimTransform);

            const stack = builder.buildGlobalTransformStack(registry, [EmptyToNullTransform]);

            expect(stack).toEqual([TrimTransform, TrimTransform]);
        });
    });

    describe("buildGlobalTransformStack — isolation from registry mutation", () => {
        test("a stack built before a later registration reflects only the transforms present at build time", () => {
            const builder = new InputTransformStackBuilder();
            const registry = registryWith(TrimTransform);

            const stack = builder.buildGlobalTransformStack(registry);
            registry.registerInputTransforms(EmptyToNullTransform);

            // The builder reads a snapshot of registry.transforms at call time; a
            // later append must not retroactively appear in an already-built stack.
            expect(stack).toEqual([TrimTransform]);
        });
    });
});
