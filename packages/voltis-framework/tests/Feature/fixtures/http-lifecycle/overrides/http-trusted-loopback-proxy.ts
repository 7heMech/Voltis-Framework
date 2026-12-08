// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

/**
 * Trusts the loopback peer the feature suite connects from, so the
 * forwarded headers a test writes onto the wire are honoured exactly as a
 * proxy's would be. The body cap matches the lifecycle scenario's.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 1024,
    trustedProxies: "127.0.0.1,::1",
};
