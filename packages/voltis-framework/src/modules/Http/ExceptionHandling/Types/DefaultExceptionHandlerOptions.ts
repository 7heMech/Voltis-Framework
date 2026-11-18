import type { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import type { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";

/**
 * What the kernel gives the default handler to render HTML error pages
 * with. Each is optional: a handler built with none renders the built-in
 * page through a renderer of its own, with no nonce and no links.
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
};
