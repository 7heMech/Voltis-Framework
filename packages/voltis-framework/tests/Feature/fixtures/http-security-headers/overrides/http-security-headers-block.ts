// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * HTTP config for the security-header feature scenario. The `securityHeaders`
 * block deliberately varies every configurable family the feature exposes so
 * the suite can prove each one crosses boot → normaliser → stamper → wire:
 * `frameOptions` replaces a default (DENY over SAMEORIGIN), `hsts` — opt-in
 * framework-wide — is enabled with a max-age shrunk to a value only the
 * config could have produced, and the other two off-by-default headers (CSP
 * in report-only form, Permissions-Policy) are switched on. `trustedProxies`
 * names the loopback peer so a test-supplied `X-Forwarded-Proto: https` is
 * honoured and `request.secure()` — the HSTS emission gate — becomes
 * reachable over the plain-HTTP loopback socket.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "127.0.0.1",
    securityHeaders: {
        frameOptions: "DENY",
        hsts: { maxAgeSeconds: 60 },
        contentSecurityPolicy: { policy: "default-src 'self'", reportOnly: true },
        permissionsPolicy: "camera=()",
    },
};
