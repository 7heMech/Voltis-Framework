// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * HTTP config for the views scenario: a content security policy whose
 * script and style sources need the response's nonce, so a served view's
 * inline tags must carry the nonce the header names.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    securityHeaders: {
        contentSecurityPolicy: {
            policy: "default-src 'self'; script-src 'self' 'nonce-{csp-nonce}'; style-src 'self' 'nonce-{csp-nonce}'",
        },
    },
};
