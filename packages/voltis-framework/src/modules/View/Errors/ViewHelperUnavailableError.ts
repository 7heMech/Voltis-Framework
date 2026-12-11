import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown when a view calls one of its helpers where the helper has
 * nothing to read: outside a render, such as in the view's constructor or
 * after its page was sent, or in a render that has no request behind it.
 */
export class ViewHelperUnavailableError extends ViewError
{
    public static override readonly displayName: string = "ViewHelperUnavailableError";

    public override readonly code = "view-helper-unavailable" as const;

    public readonly helperName: string;

    public constructor(helperName: string, explanation: string, options?: { cause?: unknown })
    {
        super(`${helperName}() is unavailable: ${explanation}`, options);
        this.name = "ViewHelperUnavailableError";
        this.helperName = helperName;
    }
}
