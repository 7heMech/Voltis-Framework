import type { Context } from "@voltis/modules/Http/Context";
import type { ContentSecurityPolicyNonce } from "@voltis/modules/Http/SecurityHeaders/ContentSecurityPolicyNonce";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewSessionReader } from "@voltis/modules/View/Contracts/ViewSessionReader";
import type { ViewUrlBuilder } from "@voltis/modules/View/Contracts/ViewUrlBuilder";
import { RenderKind } from "@voltis/modules/View/Enums/RenderKind";

/**
 * The context of a view rendered for an HTTP response: what the view's
 * render can reach of the request it answers.
 */
export class HttpViewRenderContext implements ViewRenderContext
{
    public readonly kind: RenderKind = RenderKind.Page;

    private readonly context: Context;
    private readonly urlGenerator: UrlGenerator | null;

    // The request's nonce, or null when the configured content security
    // policy does not use one, and a nonce on a tag would mean nothing.
    private readonly requestNonce: ContentSecurityPolicyNonce | null;

    public constructor(context: Context, urlGenerator: UrlGenerator | null, requestNonce: ContentSecurityPolicyNonce | null)
    {
        this.context = context;
        this.urlGenerator = urlGenerator;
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

    /**
     * The request's session, read from its context at this call. On a
     * request with no session it throws what `context.session` throws,
     * which names the missing session middleware.
     */
    public sessionReader(): ViewSessionReader | null
    {
        return this.context.session;
    }

    /**
     * The URL generator the server gave the request's context, or `null`
     * on a context built without one.
     */
    public urlBuilder(): ViewUrlBuilder | null
    {
        return this.urlGenerator;
    }
}
