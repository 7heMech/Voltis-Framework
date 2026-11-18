import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import { StandaloneViewRenderContext } from "@voltis/modules/View/Rendering/StandaloneViewRenderContext";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import { ViewRenderPass } from "@voltis/modules/View/Rendering/ViewRenderPass";
import type { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import type { CompiledTemplate } from "@voltis/modules/View/Types/CompiledTemplate";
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
 * which JavaScript builds once for each place a template is written.
 */
export class ViewRenderer
{
    public static readonly displayName: string = "ViewRenderer";

    private readonly compiledTemplates: WeakMap<TemplateStringsArray, CompiledTemplate> = new WeakMap();

    // What a view's sanitise() cleans through, whichever channel the
    // render is for.
    private readonly sanitiser: HtmlSanitiser;

    public constructor(sanitiser: HtmlSanitiser)
    {
        this.sanitiser = sanitiser;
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
    public renderWithContext(renderable: View<object> | Template, renderContext: ViewRenderContext): string
    {
        return new ViewRenderPass(this, { context: renderContext, sanitiser: this.sanitiser }).render(renderable);
    }

    /**
     * The compiled form of a template, compiled now if this is the first
     * time its text has been rendered. A template the compiler refuses is
     * not kept, so it is refused again, with the same error, on its next
     * render. `origin` names where the template is, for that error.
     */
    public compiledTemplateOf(template: Template, origin: string): CompiledTemplate
    {
        const knownTemplate = this.compiledTemplates.get(template.strings);

        if (knownTemplate !== undefined)
        {
            return knownTemplate;
        }

        const compiledTemplate = TemplateCompiler.compile(template.strings, origin);

        this.compiledTemplates.set(template.strings, compiledTemplate);

        return compiledTemplate;
    }
}
