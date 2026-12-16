// Composed over `input-transforms` as `config/http.ts`.
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * Direct-connection mode, with `jsonBody` limits far below the
 * framework's defaults of 64 levels and 100,000 values, so a body just
 * past them is small to send, and a refusal shows the limits went from
 * this file, through `HttpFrameworkModule` and the server, to the
 * request.
 */
export const httpConfig: HttpConfigShape = {
    // The one required value — 16 MiB, matching the create-voltis default.
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    jsonBody: {
        maxDepth: 3,
        maxValues: 6,
    },
};
