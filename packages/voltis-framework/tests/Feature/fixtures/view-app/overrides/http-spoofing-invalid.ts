// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

/**
 * The views scenario's HTTP config with a method spoofing setting that is
 * not a boolean, as a file read from an environment string could hold, so
 * the boot must fail on it. The cast gets the value past the types on
 * purpose.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    allowMethodSpoofing: "yes" as unknown as boolean,
    securityHeaders: {
        contentSecurityPolicy: {
            policy: "default-src 'self'; script-src 'self' 'nonce-{csp-nonce}'; style-src 'self' 'nonce-{csp-nonce}'",
        },
    },
};
