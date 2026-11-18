import { ViewError } from "@voltis/modules/View/Errors/ViewError";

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
            `${viewName}.render() returned ${InvalidRenderResultError.describe(renderResult)}. A view's render() ` +
            `returns an html template, or another view such as a layout.${InvalidRenderResultError.adviceFor(renderResult)}`,
            options
        );
        this.name = "InvalidRenderResultError";
        this.viewName = viewName;
    }

    /** What was returned, by its kind and never by its content. */
    private static describe(renderResult: unknown): string
    {
        if (renderResult === null || renderResult === undefined)
        {
            return String(renderResult);
        }
        else if (typeof renderResult === "string")
        {
            return "text";
        }
        else if (InvalidRenderResultError.isPromise(renderResult))
        {
            return "a Promise";
        }
        else if (Array.isArray(renderResult))
        {
            return "an array";
        }
        else if (typeof renderResult === "object")
        {
            return "an object";
        }

        return `a ${typeof renderResult}`;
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
        else if (InvalidRenderResultError.isPromise(renderResult))
        {
            return " render() cannot be async: load the data before rendering, and pass it to the view as a prop.";
        }
        else if (Array.isArray(renderResult))
        {
            return " Put the array inside a template: html`${ items }`.";
        }

        return "";
    }

    private static isPromise(renderResult: unknown): boolean
    {
        return typeof renderResult === "object"
            && renderResult !== null
            && typeof (renderResult as { then?: unknown }).then === "function";
    }
}
