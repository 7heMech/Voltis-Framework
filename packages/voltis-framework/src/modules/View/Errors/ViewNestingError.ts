import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown while a view renders when views, templates or arrays are nested
 * more deeply than any page needs, which in practice means a view whose
 * `render()` returns itself, two views that return each other, or an
 * array that holds itself.
 */
export class ViewNestingError extends ViewError
{
    public static override readonly displayName: string = "ViewNestingError";

    public override readonly code = "view-nesting-too-deep" as const;

    public readonly origin: string;

    public readonly maximumDepth: number;

    public constructor(origin: string, maximumDepth: number, options?: { cause?: unknown })
    {
        super(
            `Views, templates or arrays are nested more than ${maximumDepth} deep in ${origin}. ` +
            "A view's render() most likely returns the view itself, two views return each other, or an array holds itself.",
            options
        );
        this.name = "ViewNestingError";
        this.origin = origin;
        this.maximumDepth = maximumDepth;
    }
}
