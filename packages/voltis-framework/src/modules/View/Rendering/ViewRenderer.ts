import type { AssetTagRenderer } from "@voltis/modules/View/Assets/AssetTagRenderer";
import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import { StandaloneViewRenderContext } from "@voltis/modules/View/Rendering/StandaloneViewRenderContext";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import { ViewRenderPass } from "@voltis/modules/View/Rendering/ViewRenderPass";
import type { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { RenderableView } from "@voltis/modules/View/RenderableView";
import type { Template } from "@voltis/modules/View/Template";
import type { CompiledTemplate } from "@voltis/modules/View/Types/CompiledTemplate";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";
import type { View } from "@voltis/modules/View/View";

/**
 * Renders a view, or a template, to a string of HTML.
 *
 * `response.view()` goes through it for a page. Inject it to render a
 * view where there is no response to send, in a command or a job:
 *
 *   ```ts
 *   const html = this.views.render(new ReceiptView({ order }));
 *   ```
 *
 * It keeps each template's compiled form, so the text of a template is
 * walked once, the first time it renders, and every later render follows
 * the compiled steps. A template is found again by the array of its text,
 * which JavaScript builds once for each place a template is written, and
 * is compiled once for each kind of place it is rendered in: a page's
 * own level, or inside SVG, MathML or a `<noscript>`.
 */
export class ViewRenderer
{
    public static readonly displayName: string = "ViewRenderer";

    private readonly compiledTemplates: WeakMap<TemplateStringsArray, Map<string, CompiledTemplate>> = new WeakMap();

    // What a view's sanitise() cleans through, whichever channel the
    // render is for.
    private readonly sanitiser: HtmlSanitiser;

    // What a view's assets() writes its tags through, or null for a
    // renderer built without the application's front end, whose views
    // cannot call assets().
    private readonly assetTagRenderer: AssetTagRenderer | null;

    public constructor(sanitiser: HtmlSanitiser, assetTagRenderer: AssetTagRenderer | null = null)
    {
        this.sanitiser = sanitiser;
        this.assetTagRenderer = assetTagRenderer;
    }

    /**
     * Render with no request behind the render: nothing a view reads
     * from a request is available to it.
     */
    public render(renderable: View<object> | Template): string
    {
        return this.renderWithContext(renderable, new StandaloneViewRenderContext());
    }

    /**
     * Render with the context its caller supplies. This is what a
     * channel calls: the HTTP response gives each render the context of
     * its request.
     */
    public renderWithContext(renderable: RenderableView<object> | Template, renderContext: ViewRenderContext): string
    {
        return new ViewRenderPass(this, renderContext, this.sanitiser, this.assetTagRenderer).render(renderable);
    }

    /**
     * Read the front-end build's manifest now, when there is one. The
     * HTTP server calls this as it starts, so a manifest that cannot be
     * used stops the server with `AssetManifestInvalidError` before it
     * answers a request. Anything else that renders reads the manifest
     * at its first `assets()` call.
     */
    public loadAssetManifest(): void
    {
        this.assetTagRenderer?.loadManifest();
    }

    /**
     * The origin of the Vite development server that pages load the
     * front end from, such as `http://localhost:5173`, or `null` when
     * they load the build. It is only ever an origin in development,
     * while that server is running. The HTTP kernel reads it for each
     * response, to let the page's content security policy reach that
     * server.
     */
    public frontEndDevelopmentServerOrigin(): string | null
    {
        return this.assetTagRenderer === null ? null : this.assetTagRenderer.frontEndDevelopmentServerOrigin();
    }

    /**
     * Whether pages have a front end to load: the build's manifest is
     * there, or, in development, a Vite development server is running.
     * The HTTP server reads it as it starts.
     */
    public hasFrontEnd(): boolean
    {
        if (this.assetTagRenderer === null)
        {
            return false;
        }

        return this.assetTagRenderer.hasBuiltFrontEnd() || this.assetTagRenderer.frontEndDevelopmentServerOrigin() !== null;
    }

    /**
     * The compiled form of a template for the place it is rendered in,
     * compiled now if this is the first time its text has been rendered
     * in that kind of place. A template the compiler refuses is not kept,
     * so it is refused again, with the same error, on its next render.
     * `origin` names where the template is, for that error.
     */
    public compiledTemplateOf(template: Template, origin: string, context: MarkupContext = MarkupContexts.PAGE): CompiledTemplate
    {
        const contextKey = MarkupContexts.keyOf(context);
        const compiledByContext = this.compiledTemplates.get(template.strings) ?? new Map<string, CompiledTemplate>();
        const knownTemplate = compiledByContext.get(contextKey);

        if (knownTemplate !== undefined)
        {
            return knownTemplate;
        }

        const compiledTemplate = TemplateCompiler.compile(template.strings, origin, context);

        compiledByContext.set(contextKey, compiledTemplate);
        this.compiledTemplates.set(template.strings, compiledByContext);

        return compiledTemplate;
    }
}
