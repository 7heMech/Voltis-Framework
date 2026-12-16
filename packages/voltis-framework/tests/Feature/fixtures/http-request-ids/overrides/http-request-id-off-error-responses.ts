// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * Requests keep their id and the response header carries it, but error
 * responses do not show it: the one setting of the block varied, so a
 * response that still shows the id there can only mean the block never
 * reached the default exception handler.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    requestId: {
        errorResponses: false,
    },
};
