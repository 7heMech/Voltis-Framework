// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

/**
 * The views scenario's HTTP config with a referrer policy under which a
 * browser sends no path in its Referer, even between the application's
 * own pages, so a redirect back cannot know the page a form came from.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    securityHeaders: {
        contentSecurityPolicy: {
            policy: "default-src 'self'; script-src 'self' 'nonce-{csp-nonce}'; style-src 'self' 'nonce-{csp-nonce}'",
        },
        referrerPolicy: "no-referrer",
    },
};
