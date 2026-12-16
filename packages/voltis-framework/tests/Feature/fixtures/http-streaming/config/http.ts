import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * HTTP config for the streaming feature fixture. Direct-connection mode (no
 * trusted proxies). The `streaming` block sets a deliberately FAST heartbeat
 * interval (120 ms instead of the 15 s framework default) so a feature test can
 * observe config-driven heartbeat comment frames within a bounded read — an
 * SSE route that does NOT override the interval per-route proves the whole
 * config → SystemKernel → HttpServer → HttpResponse threading end to end.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    streaming: {
        heartbeatIntervalMs: 120,
    },
};
