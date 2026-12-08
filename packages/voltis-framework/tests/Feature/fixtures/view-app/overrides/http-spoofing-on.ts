// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

/**
 * The views scenario's HTTP config with method spoofing on: a POST whose
 * query string names `_method=PUT` is handled as a PUT.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    allowMethodSpoofing: true,
    securityHeaders: {
        contentSecurityPolicy: {
            policy: "default-src 'self'; script-src 'self' 'nonce-{csp-nonce}'; style-src 'self' 'nonce-{csp-nonce}'",
        },
    },
};
