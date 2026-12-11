import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * Minimal HTTP config so `HttpFrameworkModule.register()` passes during
 * application-boot tests. Direct-connection mode — no trusted proxies.
 */
export const httpConfig: HttpConfigShape = {
    // The one required value — 16 MiB, matching the create-voltis default.
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
};
