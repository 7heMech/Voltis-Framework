// Composed over `queue-live-app` as `config/http.ts`.
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * The queue live fixture's HTTP settings, with method spoofing on, so a
 * case can send a POST that asks to be handled as a DELETE and see the
 * request judged as the route it is handled by.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    allowMethodSpoofing: true,
};
