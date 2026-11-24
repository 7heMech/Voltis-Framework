// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

// Requests are given no id at all.
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    requestId: {
        enabled: false,
    },
};
