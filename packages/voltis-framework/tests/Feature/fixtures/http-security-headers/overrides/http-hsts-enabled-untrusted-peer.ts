// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * HTTP config for the HSTS spoof-canary scenario: HSTS is ENABLED (it is
 * opt-in framework-wide) while NO proxies are trusted — the one
 * configuration where a client-supplied `X-Forwarded-Proto: https` is the
 * only thing that could ever open the emission gate. The suite proves it
 * cannot: an untrusted peer's forwarded scheme must never be honoured.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    securityHeaders: {
        hsts: {},
    },
};
