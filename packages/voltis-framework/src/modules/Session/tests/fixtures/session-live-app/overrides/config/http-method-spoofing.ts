// Composed over `live-app` as `config/http.ts`.
import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

/**
 * The base fixture's HTTP config with method spoofing on, so a POST that
 * names DELETE in `_method` is handled as a DELETE, and a case can show
 * that a GET is never handled as anything but a GET.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    allowMethodSpoofing: true,
};
