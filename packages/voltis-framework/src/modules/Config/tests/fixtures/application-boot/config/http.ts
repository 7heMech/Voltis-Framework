import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

// Minimal HTTP config so `HttpFrameworkModule.register()` passes during
// application-boot tests. Direct-connection mode — no trusted proxies.
export const httpConfig: HttpConfigShape = {
    trustedProxies: "",
};
