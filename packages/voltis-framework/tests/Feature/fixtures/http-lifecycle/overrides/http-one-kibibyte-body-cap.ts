// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * The body cap is set deliberately small (1 KiB) so a modest over-the-wire
 * payload trips both the framework's Content-Length guard and Bun's
 * `maxRequestBodySize` transport ceiling, letting the feature suite assert
 * transport-level rejection of an oversized body. Direct-connection mode —
 * no trusted proxies.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 1024,
    trustedProxies: "",
};
