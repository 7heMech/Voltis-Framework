import { AttributeSet } from "#voltis/modules/View/AttributeSet";
import type { ViewRenderContext } from "#voltis/modules/View/Contracts/ViewRenderContext";
import { RenderKind } from "#voltis/modules/View/Enums/RenderKind";
import { ViewHelperUnavailableError } from "#voltis/modules/View/Errors/ViewHelperUnavailableError";
import type { SanitisationPolicy } from "#voltis/modules/View/Sanitisation/SanitisationPolicy";
import type { Template } from "#voltis/modules/View/Template";
import type { TrustedHtml } from "#voltis/modules/View/TrustedHtml";
import type { AttributeMap } from "#voltis/modules/View/Types/AttributeMap";
import type { NoViewProps } from "#voltis/modules/View/Types/NoViewProps";
import type { ViewRenderBinding } from "#voltis/modules/View/Types/ViewRenderBinding";

/**
 * What the renderer renders: the base under a page's `View` and under the
 * Mail module's `MailView`. It holds what both kinds share, which is the
 * props, the binding to the render in progress, and the helpers that read
 * nothing from a request.
 *
 * Internal to the framework. Application code extends `View` or
 * `MailView`, never this class, and it is not exported from
 * `voltis/view`.
 */
export abstract class RenderableView<PropsType extends object = NoViewProps>
{
    // Registry symbols, so a view and its kind are recognised across
    // copies of this module, where `instanceof` would not hold.
    private static readonly RENDERABLE_BRAND: symbol = Symbol.for("voltis.view.renderableView");

    private static readonly RENDER_KIND: symbol = Symbol.for("voltis.view.renderKind");

    private static readonly NO_PROPS: NoViewProps = Object.freeze({});

    public readonly props: PropsType;

    // Set by the renderer for the length of this view's render(), and
    // null at every other time.
    private activeRender: ViewRenderBinding | null = null;

    protected constructor(renderKind: RenderKind, props: PropsType | undefined)
    {
        this.props = (props ?? RenderableView.NO_PROPS) as PropsType;

        Object.defineProperty(this, RenderableView.RENDERABLE_BRAND, { value: true });
        Object.defineProperty(this, RenderableView.RENDER_KIND, { value: renderKind });
    }

    /**
     * The view's HTML: an `html` template, or another view of the same
     * kind, such as a layout, built around this view's content.
     */
    public abstract render(): Template | RenderableView<object>;

    public static isRenderableView(candidate: unknown): candidate is RenderableView<object>
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[RenderableView.RENDERABLE_BRAND] === true;
    }

    /** The kind of render `view` belongs in. */
    public static renderKindOf(view: RenderableView<object>): RenderKind
    {
        const renderKind = (view as unknown as Record<symbol, unknown>)[RenderableView.RENDER_KIND];

        return renderKind === RenderKind.Mail ? RenderKind.Mail : RenderKind.Page;
    }

    /**
     * Run a view's `render()` with what its helpers read in reach of
     * them. Called by the renderer for every view it renders;
     * application code calls `response.view()` or `ViewRenderer.render()`.
     */
    public static renderWithBinding(view: RenderableView<object>, binding: ViewRenderBinding): Template | RenderableView<object>
    {
        const outerRender = view.activeRender;

        view.activeRender = binding;

        try
        {
            return view.render();
        }
        finally
        {
            view.activeRender = outerRender;
        }
    }

    /**
     * What `view`'s helpers reach while it renders. A helper is usable
     * only while its view renders: not in the view's constructor, and
     * not after `render()` has returned.
     */
    public static activeBindingOf(view: RenderableView<object>, helperName: string): ViewRenderBinding
    {
        if (view.activeRender === null)
        {
            throw new ViewHelperUnavailableError(
                helperName,
                "it reads from the render in progress, so it can be called only while the view renders, from render() " +
                "or from a getter or method render() calls. It was called before the render began or after it ended."
            );
        }

        return view.activeRender;
    }

    /**
     * Clean HTML that someone outside the application wrote, so it can
     * be shown as HTML:
     *
     *   ```ts
     *   html`<article>${ this.sanitise(this.props.comment.body) }</article>`
     *   ```
     *
     * With no policy, only text formatting, lists, headings, tables,
     * quotes, code and links are kept. Hand it a `SanitisationPolicy` to
     * keep more, such as the images a rich text editor produces:
     *
     *   ```ts
     *   html`<article>${ this.sanitise(this.props.article.body, articlePolicy) }</article>`
     *   ```
     *
     * Usable while the view renders.
     */
    protected sanitise(untrustedHtml: string, policy?: SanitisationPolicy): TrustedHtml
    {
        return RenderableView.activeBindingOf(this, "sanitise").sanitiser.sanitise(untrustedHtml, policy);
    }

    /**
     * A set of attributes to write into a tag, for attributes that are
     * there only some of the time:
     *
     *   ```ts
     *   html`<button ${ this.attributes({ type: "submit", disabled: this.props.isLocked }) }>Save</button>`
     *   ```
     *
     * `true` writes the attribute with no value, `false`, `null` and
     * `undefined` leave it out, and text or a number is written escaped
     * and quoted. An event handler, `style`, `srcset` and `srcdoc` are
     * refused by name, and a URL is checked as it is in a template.
     */
    protected attributes(attributeMap: AttributeMap): AttributeSet
    {
        return AttributeSet.fromMap(attributeMap);
    }

    /**
     * The context of the render in progress, for a helper to read from.
     * A helper is usable only while its view renders: not in the view's
     * constructor, and not after `render()` has returned.
     */
    protected renderContext(helperName: string): ViewRenderContext
    {
        return RenderableView.activeBindingOf(this, helperName).context;
    }
}
