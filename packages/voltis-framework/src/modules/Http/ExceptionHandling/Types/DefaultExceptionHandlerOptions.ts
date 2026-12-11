import type { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import type { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";

/**
 * What the kernel gives the default handler to render error responses
 * with. Each is optional: a handler built with none renders the built-in
 * page through a renderer of its own, with no nonce and no links, and
 * shows a request's id on its error responses when the request has one.
 */
export type DefaultExceptionHandlerOptions = {
    /** The renderer the application's views render through. */
    readonly viewRenderer?: ViewRenderer | undefined;

    /** The views the application mapped to error statuses. */
    readonly errorViews?: ErrorViewMap | undefined;

    /** What an error view's link helpers build URLs with. */
    readonly urlGenerator?: UrlGenerator | undefined;

    /**
     * Whether the configured content security policy uses a nonce, which
     * decides whether an error page's tags carry the request's.
     */
    readonly contentSecurityPolicyUsesNonce?: boolean | undefined;

    /**
     * Whether an error response shows the request's id, on the HTML page
     * and in the JSON body (`http.requestId.errorResponses`). On when
     * omitted.
     */
    readonly showsRequestIdOnErrorResponses?: boolean | undefined;
};
