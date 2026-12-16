import type { InputTransformReference } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";

// Holds the application-wide ordered list of input transforms, collected from the HTTP
// kernel's `inputTransforms` declaration at boot. Mirrors `MiddlewareGlobalRegistry`,
// but order is significant (it is the apply order) and duplicates are permitted — a
// transform listed twice simply runs twice, which is the author's explicit choice.
export class InputTransformGlobalRegistry
{
    private readonly transformReferences: InputTransformReference[] = [];

    public registerInputTransforms(...references: InputTransformReference[]): this
    {
        this.transformReferences.push(...references);

        return this;
    }

    public get transforms(): readonly InputTransformReference[]
    {
        return [...this.transformReferences];
    }
}
