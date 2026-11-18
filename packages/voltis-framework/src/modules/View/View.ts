import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import { ViewHelperUnavailableError } from "@voltis/modules/View/Errors/ViewHelperUnavailableError";
import type { Template } from "@voltis/modules/View/Template";
import type { NoViewProps } from "@voltis/modules/View/Types/NoViewProps";
import type { ViewConstructorArguments } from "@voltis/modules/View/Types/ViewConstructorArguments";

/**
 * The base of every server-rendered view: a page, a layout, or a piece of
 * one.
 *
 * A view is given its data as `props` and turns it into HTML in
 * `render()`, which returns an `html` template, or another view that
 * wraps this one's content:
 *
 *   ```ts
 *   export class CartView extends View<{ readonly cart: CartDto }>
 *   {
 *       public render(): Template
 *       {
 *           return html`<h1>${this.props.cart.items.length} items</h1>`;
 *       }
 *   }
 *   ```
 *
 * Light logic may sit in `render()`. Anything heavier belongs in a getter
 * or a method of the view, so `render()` reads like the page.
 *
 * A view is built with a plain `new`, never through the container, so it
 * takes no dependencies: whatever it shows arrives in its props.
 */
export abstract class View<PropsType extends object = NoViewProps>
{
    // A registry symbol, so a view is recognised across copies of this
    // module, where `instanceof` would not hold.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.view");

    private static readonly NO_PROPS: NoViewProps = Object.freeze({});

    public readonly props: PropsType;

    // Set by the renderer for the length of this view's render(), and
    // null at every other time.
    private activeRenderContext: ViewRenderContext | null = null;

    public constructor(...propsArgument: ViewConstructorArguments<PropsType>)
    {
        this.props = (propsArgument[0] ?? View.NO_PROPS) as PropsType;

        Object.defineProperty(this, View.BRAND, { value: true });
    }

    /**
     * The view's HTML: an `html` template, or another view, such as a
     * layout, built around this view's content.
     */
    public abstract render(): Template | View<object>;

    public static isView(candidate: unknown): candidate is View<object>
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[View.BRAND] === true;
    }

    /**
     * Run a view's `render()` with a render context in reach of its
     * helpers. Called by the renderer for every view it renders;
     * application code calls `response.view()` or `ViewRenderer.render()`.
     */
    public static renderWithContext(view: View<object>, renderContext: ViewRenderContext): Template | View<object>
    {
        const outerRenderContext = view.activeRenderContext;

        view.activeRenderContext = renderContext;

        try
        {
            return view.render();
        }
        finally
        {
            view.activeRenderContext = outerRenderContext;
        }
    }

    /**
     * The context of the render in progress, for a helper to read from.
     * A helper is usable only while its view renders: not in the view's
     * constructor, and not after `render()` has returned.
     */
    protected renderContext(helperName: string): ViewRenderContext
    {
        if (this.activeRenderContext === null)
        {
            throw new ViewHelperUnavailableError(
                helperName,
                "a view's helpers can be called only while the view renders, from render() or from a getter or " +
                "method render() calls. It was called before the render began or after it ended."
            );
        }

        return this.activeRenderContext;
    }
}
