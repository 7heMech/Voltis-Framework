import type { ViewSessionReader } from "@voltis/modules/View/Contracts/ViewSessionReader";
import type { ViewUrlBuilder } from "@voltis/modules/View/Contracts/ViewUrlBuilder";
import type { RenderKind } from "@voltis/modules/View/Enums/RenderKind";

/**
 * What one render of a view can reach beyond the view's own props. The
 * renderer gives it to every view it renders, the nested ones included.
 *
 * The View module declares it and knows nothing of what stands behind
 * it, so a view renders the same way in an HTTP response and anywhere
 * else: whoever starts the render supplies the context.
 */
export interface ViewRenderContext
{
    /**
     * What the render is for: a page, or the body of an email. A view of
     * the other kind is refused in it.
     */
    readonly kind: RenderKind;

    /**
     * The content security policy nonce of the response being rendered,
     * or `null` when no nonce is in play: the policy does not use one,
     * or the render is not for a response.
     */
    readonly nonce: string | null;

    /**
     * The session of the request being answered, for the form helpers,
     * or `null` when the render has no request behind it. It is called
     * each time a helper reads the session and never before, so a view
     * that uses no form helper never touches the session. A context may
     * throw an error of its own when the request has no session.
     */
    sessionReader(): ViewSessionReader | null;

    /**
     * What the link helpers build URLs with, or `null` when the render
     * has nothing to build them with.
     */
    urlBuilder(): ViewUrlBuilder | null;
}
