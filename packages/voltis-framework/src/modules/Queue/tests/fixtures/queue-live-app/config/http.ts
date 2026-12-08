import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

/**
 * Minimal HTTP config so `HttpFrameworkModule.register()` passes during
 * the queue fixture's full boots. Direct-connection mode — no trusted proxies.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
};
