import type { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import type { ViewRenderContext } from "#voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewSessionReader } from "#voltis/modules/View/Contracts/ViewSessionReader";
import type { ViewUrlBuilder } from "#voltis/modules/View/Contracts/ViewUrlBuilder";
import { RenderKind } from "#voltis/modules/View/Enums/RenderKind";

/**
 * The context of a view rendered as an error page. It has no session
 * to read, whichever route failed, so an error view behaves the same
 * for an unmatched path, which never had a session, and for a route
 * that did: the form helpers throw in both. It does carry the request's
 * nonce and what builds links, so an error page's own style and its
 * links work.
 */
export class ErrorViewRenderContext implements ViewRenderContext
{
    public readonly kind: RenderKind = RenderKind.Page;

    private readonly readRequestNonce: (() => string) | null;
    private readonly urlGenerator: UrlGenerator | null;

    /**
     * `readRequestNonce` hands over the request's nonce, and is `null`
     * when the configured content security policy does not use one. It
     * is called only when a tag that takes a nonce is written.
     */
    public constructor(readRequestNonce: (() => string) | null, urlGenerator: UrlGenerator | null)
    {
        this.readRequestNonce = readRequestNonce;
        this.urlGenerator = urlGenerator;
    }

    public get nonce(): string | null
    {
        return this.readRequestNonce === null ? null : this.readRequestNonce();
    }

    public sessionReader(): ViewSessionReader | null
    {
        return null;
    }

    public urlBuilder(): ViewUrlBuilder | null
    {
        return this.urlGenerator;
    }
}
