import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

// Direct-connection mode — no trusted proxies. 16 MiB matches the
// create-voltis default.
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
};
