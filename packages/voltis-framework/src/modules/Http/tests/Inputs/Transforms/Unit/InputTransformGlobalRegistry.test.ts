import { describe, expect, test } from "bun:test";
import { InputTransformGlobalRegistry } from "@voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import type {
    InputTransform,
    InputTransformReference,
} from "@voltis/modules/Http/Inputs/Transforms/InputTransform";

// ---------------------------------------------------------------------------
// Dummy transforms — distinct class identities are the only thing the registry
// cares about. The registry never invokes apply(); these exist purely as
// reference values to push and read back. apply() is an identity passthrough so
// the classes still satisfy the InputTransform contract.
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

describe("InputTransformGlobalRegistry", () => {
    describe("registerInputTransforms — ordering", () => {
        test("preserves declaration order within a single register call (order IS the apply order)", () => {
            const registry = new InputTransformGlobalRegistry();

            registry.registerInputTransforms(TrimTransform, EmptyToNullTransform, UppercaseTransform);

            // The registry's whole purpose is to be the apply order, so the exact
            // sequence — not merely the membership — is the contract under test.
            expect(registry.transforms).toEqual([TrimTransform, EmptyToNullTransform, UppercaseTransform]);
        });

        test("appends across multiple register calls in call order (later registrations run later)", () => {
            const registry = new InputTransformGlobalRegistry();

            registry.registerInputTransforms(TrimTransform);
            registry.registerInputTransforms(EmptyToNullTransform, UppercaseTransform);

            expect(registry.transforms).toEqual([TrimTransform, EmptyToNullTransform, UppercaseTransform]);
        });

        test("a register call with no arguments leaves the existing order untouched", () => {
            const registry = new InputTransformGlobalRegistry();

            registry.registerInputTransforms(TrimTransform, EmptyToNullTransform);
            registry.registerInputTransforms();

            expect(registry.transforms).toEqual([TrimTransform, EmptyToNullTransform]);
        });

        test("returns the registry itself so register calls can be chained fluently", () => {
            const registry = new InputTransformGlobalRegistry();

            const returnValue = registry.registerInputTransforms(TrimTransform);

            expect(returnValue).toBe(registry);
        });

        test("fluent chaining accumulates every chained registration in order", () => {
            const registry = new InputTransformGlobalRegistry();

            registry
                .registerInputTransforms(TrimTransform)
                .registerInputTransforms(EmptyToNullTransform)
                .registerInputTransforms(UppercaseTransform);

            expect(registry.transforms).toEqual([TrimTransform, EmptyToNullTransform, UppercaseTransform]);
        });
    });

    describe("duplicates are permitted (a transform listed twice runs twice)", () => {
        test("the same class registered twice in one call appears twice in declaration order", () => {
            const registry = new InputTransformGlobalRegistry();

            registry.registerInputTransforms(TrimTransform, TrimTransform);

            // Duplicates are an explicit author choice, not a bug to dedupe — the
            // registry must keep both occurrences so the transform applies twice.
            expect(registry.transforms).toEqual([TrimTransform, TrimTransform]);
        });

        test("the same class registered across two calls appears twice, interleaved correctly", () => {
            const registry = new InputTransformGlobalRegistry();

            registry.registerInputTransforms(TrimTransform, EmptyToNullTransform);
            registry.registerInputTransforms(TrimTransform);

            expect(registry.transforms).toEqual([TrimTransform, EmptyToNullTransform, TrimTransform]);
        });

        test("a triple registration of the same class yields exactly three occurrences", () => {
            const registry = new InputTransformGlobalRegistry();

            registry.registerInputTransforms(UppercaseTransform, UppercaseTransform, UppercaseTransform);

            expect(registry.transforms).toHaveLength(3);
            expect(registry.transforms.every((reference) => reference === UppercaseTransform)).toBe(true);
        });
    });

    describe("transforms getter — returns a defensive copy", () => {
        test("a fresh empty registry exposes an empty list", () => {
            const registry = new InputTransformGlobalRegistry();

            expect(registry.transforms).toEqual([]);
        });

        test("mutating the returned array does NOT affect the registry's internal list", () => {
            const registry = new InputTransformGlobalRegistry();
            registry.registerInputTransforms(TrimTransform, EmptyToNullTransform);

            // Mutate the array the getter actually HANDED BACK (the readonly type
            // is a compile-time guard only; at runtime it is a real array). The
            // getter returns `[...transformReferences]`, so corrupting this copy
            // must not touch the registry's internal list. A regression that
            // returned the internal array directly would fail this assertion.
            const returnedArray = registry.transforms as InputTransformReference[];
            returnedArray.push(UppercaseTransform);
            returnedArray.length = 0;

            expect(registry.transforms).toEqual([TrimTransform, EmptyToNullTransform]);
        });

        test("each getter access returns a NEW array instance, never a shared reference", () => {
            const registry = new InputTransformGlobalRegistry();
            registry.registerInputTransforms(TrimTransform);

            const firstRead = registry.transforms;
            const secondRead = registry.transforms;

            // Distinct array objects each time — a returned reference that aliased
            // the internal field would let callers mutate registry state.
            expect(firstRead).not.toBe(secondRead);
            // ...but the contents are equal — same membership, fresh container.
            expect(firstRead).toEqual(secondRead);
        });

        test("a snapshot taken before a later registration does not see the newly added transform", () => {
            const registry = new InputTransformGlobalRegistry();
            registry.registerInputTransforms(TrimTransform);

            const earlySnapshot = registry.transforms;
            registry.registerInputTransforms(EmptyToNullTransform);

            // The earlier snapshot is a point-in-time copy and must not retroactively
            // grow when the registry is appended to afterwards.
            expect(earlySnapshot).toEqual([TrimTransform]);
            expect(registry.transforms).toEqual([TrimTransform, EmptyToNullTransform]);
        });
    });
});
