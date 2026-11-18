import type { Context } from "@voltis/modules/Http/Context";
import type { ContentSecurityPolicyNonce } from "@voltis/modules/Http/SecurityHeaders/ContentSecurityPolicyNonce";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { HttpViewRenderContext } from "@voltis/modules/Http/View/HttpViewRenderContext";
import type { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import type { View } from "@voltis/modules/View/View";

/**
 * Renders views for one request's response. `Context.create` builds one
 * for each request from the renderer the server resolved at boot, and
 * the response's `view()` renders through it, so a rendered page always
 * has the context of the request it answers.
 */
export class RequestViewRendering
{
    private readonly renderer: ViewRenderer;
    private readonly renderContext: HttpViewRenderContext;

    /**
     * `context` is the request's own, which a view's form helpers read
     * the session through. `urlGenerator` is what its link helpers build
     * URLs with, and `null` on a context built without one. `nonceForTags`
     * is the request's nonce when the configured content security policy
     * uses one, and `null` when it does not.
     */
    public constructor(
        renderer: ViewRenderer,
        context: Context,
        urlGenerator: UrlGenerator | null,
        nonceForTags: ContentSecurityPolicyNonce | null
    )
    {
        this.renderer = renderer;
        this.renderContext = new HttpViewRenderContext(context, urlGenerator, nonceForTags);
    }

    public render(view: View<object>): string
    {
        return this.renderer.renderWithContext(view, this.renderContext);
    }
}
