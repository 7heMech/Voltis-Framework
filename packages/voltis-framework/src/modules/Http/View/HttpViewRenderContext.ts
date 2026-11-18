import type { ContentSecurityPolicyNonce } from "@voltis/modules/Http/SecurityHeaders/ContentSecurityPolicyNonce";
import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";

/**
 * The context of a view rendered for an HTTP response: what the view's
 * render can reach of the request it answers.
 */
export class HttpViewRenderContext implements ViewRenderContext
{
    // The request's nonce, or null when the configured content security
    // policy does not use one, and a nonce on a tag would mean nothing.
    private readonly requestNonce: ContentSecurityPolicyNonce | null;

    public constructor(requestNonce: ContentSecurityPolicyNonce | null)
    {
        this.requestNonce = requestNonce;
    }

    /**
     * Read when the renderer first writes a tag that takes a nonce, which
     * is what makes the request's nonce, if nothing has yet.
     */
    public get nonce(): string | null
    {
        return this.requestNonce === null ? null : this.requestNonce.value;
    }
}
