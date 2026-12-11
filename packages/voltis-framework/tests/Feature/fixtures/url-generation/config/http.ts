import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * Minimal HTTP config so HttpFrameworkModule.register() passes — direct
 * connection mode, no trusted proxies.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
};
