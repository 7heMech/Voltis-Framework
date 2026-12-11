import { ViewStackReason } from "#voltis/modules/View/Enums/ViewStackReason";
import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown while a page renders when a stack is used in a way that cannot
 * work: content pushed to a stack no view placed, a stack placed twice or
 * somewhere other than between tags, or a push of something that is not
 * a template.
 *
 * A stack is a place a view marks with `stack()`, which views rendered
 * anywhere in the same page add to with `pushTo()`.
 */
export class ViewStackError extends ViewError
{
    public static override readonly displayName: string = "ViewStackError";

    public override readonly code = "view-stack" as const;

    public readonly reason: ViewStackReason;

    /** The stack's name as it was given, or a description of what was given in place of one. */
    public readonly stackName: string;

    /** The view whose render met the problem, or `a template`. */
    public readonly origin: string;

    public constructor(reason: ViewStackReason, stackName: string, origin: string, options?: { cause?: unknown })
    {
        super(ViewStackError.describe(reason, stackName, origin), options);
        this.name = "ViewStackError";
        this.reason = reason;
        this.stackName = stackName;
        this.origin = origin;
    }

    private static describe(reason: ViewStackReason, stackName: string, origin: string): string
    {
        const quotedName = JSON.stringify(stackName);
        const outlet = `\${ this.stack(${quotedName}) }`;

        if (reason === ViewStackReason.NothingPlaced)
        {
            return `${origin} pushed to the stack ${quotedName}, but no view in the page placed that stack, so there ` +
                `is nowhere to write what was pushed. Put ${outlet} in the layout, where the pushed content belongs, ` +
                "such as inside <head>.";
        }
        else if (reason === ViewStackReason.PlacedTwice)
        {
            return `The stack ${quotedName} is placed a second time, in ${origin}. A stack is placed once in a page: ` +
                "everything pushed to it is written at that one place.";
        }
        else if (reason === ViewStackReason.NotBetweenTags)
        {
            return `The stack ${quotedName} is placed where it cannot be written, in ${origin}. Place ${outlet} ` +
                "between tags, such as inside <head> or at the end of <body>, never in an attribute, a <title> or a " +
                "<textarea>.";
        }
        else if (reason === ViewStackReason.PlacedInsideSvgMathOrNoscript)
        {
            return `The stack ${quotedName} is placed inside SVG, MathML or a <noscript>, in ${origin}. What is ` +
                `pushed to a stack is rendered for a page's own level, so place ${outlet} there, such as inside ` +
                "<head> or at the end of <body>.";
        }
        else if (reason === ViewStackReason.PlacedInPushedContent)
        {
            return `The stack ${quotedName} is placed inside content that ${origin} pushed to a stack. Place a stack ` +
                "in a view's own template, not in what is pushed.";
        }
        else if (reason === ViewStackReason.InvalidName)
        {
            return `A stack's name must be text that is not empty, such as "head". ${origin} gave ${stackName}.`;
        }

        return `${origin} pushed something to the stack ${quotedName} that is not an html template. pushTo() takes an ` +
            "html template, or the HTML a helper such as assets() or raw() returns.";
    }
}
