import type { ContentSecurityPolicyNonce } from "@voltis/modules/Http/SecurityHeaders/ContentSecurityPolicyNonce";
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
     * `nonceForTags` is the request's nonce when the configured content
     * security policy uses one, and `null` when it does not.
     */
    public constructor(renderer: ViewRenderer, nonceForTags: ContentSecurityPolicyNonce | null)
    {
        this.renderer = renderer;
        this.renderContext = new HttpViewRenderContext(nonceForTags);
    }

    public render(view: View<object>): string
    {
        return this.renderer.renderWithContext(view, this.renderContext);
    }
}
