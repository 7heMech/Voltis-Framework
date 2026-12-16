import { ValueKind } from "#voltis/modules/View/Errors/ValueKind";
import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown when the renderer is handed something to render that is neither
 * a view nor an `html` template: by `ViewRenderer.render()`, or by
 * `response.view()` given a class that does not extend `View`.
 *
 * TypeScript refuses both, so this is met from plain JavaScript or past a
 * cast. The message says what kind of thing was handed over, and never
 * repeats its content.
 */
export class InvalidRenderableError extends ViewError
{
    public static override readonly displayName: string = "InvalidRenderableError";

    public override readonly code = "view-invalid-renderable" as const;

    public constructor(renderable: unknown, options?: { cause?: unknown })
    {
        super(
            `The renderer was given ${ValueKind.of(renderable)} to render. It renders a view, such as ` +
            `new CartView(props), or an html template.${InvalidRenderableError.adviceFor(renderable)}`,
            options
        );
        this.name = "InvalidRenderableError";
    }

    /** One more sentence for the mistakes that have a known cause, or nothing. */
    private static adviceFor(renderable: unknown): string
    {
        if (typeof renderable === "function")
        {
            return " If this is a view's class, give the renderer an instance of it, or give response.view() the class.";
        }
        else if (typeof renderable === "string")
        {
            return " Write the HTML as a template: html`…`.";
        }
        else if (ValueKind.isPromise(renderable))
        {
            return " Await it first, and give the renderer what it resolves to.";
        }
        else if (Array.isArray(renderable))
        {
            return " Put the array inside a template: html`${ items }`.";
        }
        else if (typeof renderable === "object" && renderable !== null)
        {
            return " A class given to response.view() must extend View.";
        }

        return "";
    }
}
