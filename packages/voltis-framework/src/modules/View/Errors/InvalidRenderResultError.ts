import { ValueKind } from "#voltis/modules/View/Errors/ValueKind";
import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown while a page renders when a view's `render()` returns something
 * that is neither an `html` template nor another view: `null`, text, a
 * Promise from an `async` `render()`, or anything else.
 *
 * TypeScript refuses such a `render()` when the view is compiled, so this
 * is met from plain JavaScript or past a cast. It names the view, which
 * the failure further on, inside the renderer, would not.
 */
export class InvalidRenderResultError extends ViewError
{
    public static override readonly displayName: string = "InvalidRenderResultError";

    public override readonly code = "view-invalid-render-result" as const;

    /** The view whose `render()` returned it. */
    public readonly viewName: string;

    public constructor(viewName: string, renderResult: unknown, options?: { cause?: unknown })
    {
        super(
            `${viewName}.render() returned ${ValueKind.of(renderResult)}. A view's render() ` +
            `returns an html template, or another view such as a layout.${InvalidRenderResultError.adviceFor(renderResult)}`,
            options
        );
        this.name = "InvalidRenderResultError";
        this.viewName = viewName;
    }

    /** One more sentence for the mistakes that have a known cause, or nothing. */
    private static adviceFor(renderResult: unknown): string
    {
        if (renderResult === undefined)
        {
            return " Check that every path through render() returns.";
        }
        else if (typeof renderResult === "string")
        {
            return " Write the HTML as a template: html`…`.";
        }
        else if (ValueKind.isPromise(renderResult))
        {
            return " render() cannot be async: load the data before rendering, and pass it to the view as a prop.";
        }
        else if (Array.isArray(renderResult))
        {
            return " Put the array inside a template: html`${ items }`.";
        }

        return "";
    }
}
