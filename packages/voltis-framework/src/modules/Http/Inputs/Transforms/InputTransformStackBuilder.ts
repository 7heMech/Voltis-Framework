import type { InputTransformReference } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
import type { InputTransformGlobalRegistry } from "#voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";

// Resolves the effective ordered list of input transforms for a request: the global
// registry order minus any per-route exclusions (`.withoutInputTransform(...)`).
// Transform references are class identities, so exclusion is a direct reference match —
// no identity-resolution step is needed (unlike middleware, which also allows instances
// and bound references).
export class InputTransformStackBuilder
{
    public buildGlobalTransformStack(
        inputTransformGlobalRegistry: InputTransformGlobalRegistry,
        excludedTransforms: readonly InputTransformReference[] = []
    ): InputTransformReference[]
    {
        if (excludedTransforms.length === 0)
        {
            return [...inputTransformGlobalRegistry.transforms];
        }

        const exclusionSet = new Set(excludedTransforms);

        return inputTransformGlobalRegistry.transforms.filter((reference) => exclusionSet.has(reference) === false);
    }
}
