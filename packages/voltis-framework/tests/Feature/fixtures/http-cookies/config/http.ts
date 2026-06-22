import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

// HTTP config for the cookie feature fixture. Direct-connection mode (no
// trusted proxies). The optional `cookies` block names `XSRF-TOKEN` in the
// `except` list so a cookie with the default `Auto` protection is written
// plain (and read back raw) under that name — the canonical CSRF-token case a
// frontend reads from `document.cookie`. Every other cookie name stays
// encrypt-by-default.
export const httpConfig: HttpConfigShape = {
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    cookies: {
        except: ["XSRF-TOKEN"],
    },
};
