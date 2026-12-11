import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * Minimal HTTP config so `HttpFrameworkModule.register()` passes.
 * Direct-connection mode — no trusted proxies. No `streaming` block: the
 * fixture's event-stream route disables heartbeats per-route, so the frames a
 * draining client receives are exactly the ones shutdown produces.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
};
