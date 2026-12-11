// Composed over `minimal-app` as `config/http.ts`.
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

/**
 * The trusted-loopback shape in RFC 7239 mode: the peer is trusted, and the
 * resolver reads the `Forwarded` header instead of the `X-Forwarded-*`
 * family. The body cap matches the lifecycle scenario's.
 */
export const httpConfig: HttpConfigShape = {
    maxBodySize: 1024,
    trustedProxies: "127.0.0.1,::1",
    useForwardedHeader: true,
};
