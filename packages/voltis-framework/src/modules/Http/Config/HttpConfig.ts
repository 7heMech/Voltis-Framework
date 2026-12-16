/**
 * Type definitions for `config/http.ts` in userland. The whole object is
 * read by `HttpFrameworkModule` at framework boot.
 *
 * `config/http.ts` is a REQUIRED config file (shipped in the
 * create-voltis template). Trusted-proxy support is opt-in by VALUE —
 * the template ships `trustedProxies: ''` (direct-connection mode) — not
 * by the file's presence. A missing file fails the boot with
 * `HttpConfigMissingError`.
 */

import type { HttpCookieConfigShape } from "#voltis/modules/Http/Cookies/Config/CookieConfig";
import type { HttpStreamingConfigShape } from "#voltis/modules/Http/Streaming/Config/StreamingConfig";
import type { HttpSecurityHeadersConfigShape } from "#voltis/modules/Http/SecurityHeaders/Config/SecurityHeadersConfig";
import type { HttpRequestIdConfigShape } from "#voltis/modules/Http/RequestId/Config/RequestIdConfig";

/**
 * The canonical list of `X-Forwarded-*` header names the framework can be
 * configured to honour. This tuple is the single source of truth:
 * {@link TrustedHeaderName} is derived from it, and the trusted-proxy
 * config builds its default-all set and its runtime membership guard from
 * it too — so the type, the default set, and the check can never drift.
 *
 * Framework-internal (the public surface is the {@link TrustedHeaderName}
 * type); not re-exported from `main.ts`.
 */
export const TRUSTED_HEADER_NAMES = ["for", "proto", "host", "port"] as const;

/**
 * Which `X-Forwarded-*` headers to honour once the direct socket peer is
 * confirmed to be a trusted proxy. The four map one-to-one onto the
 * resolved request facts: `for` → client IP, `proto` → scheme, `host` →
 * host, `port` → port.
 */
export type TrustedHeaderName = typeof TRUSTED_HEADER_NAMES[number];

/**
 * A comma-separated list value as it arrives from `config/http.ts`.
 *
 * A plain string is treated as comma-separated (e.g. `'10.0.0.0/8,192.168.1.1'`
 * for `trustedProxies`, or `'shop.example.com,*.cdn.example.com'` for
 * `trustedHosts`); the framework owns the parsing, so userland config
 * never needs its own split helpers. An array form is also accepted for
 * programmatic configuration. For `trustedProxies` the sentinel `'*'`
 * trusts whatever peer connects — see {@link HttpConfigShape.trustedProxies}.
 */
export type TrustedProxySetting = string | readonly string[];

export type HttpConfigShape = {
    /**
     * Maximum request body size in bytes — the framework's request-body
     * cap, and the only REQUIRED value in `config/http.ts` (the
     * trusted-proxy keys are opt-in by value). Must be a positive whole
     * number of bytes; `ByteSize.mebibytes(16)` reads better than
     * `16777216`. Boot fails with `InvalidBodySizeLimitError` when it
     * is missing or malformed.
     *
     * Routes may override it with `.maxBodySize(...)` — stricter or
     * larger. The transport ceiling passed to `Bun.serve`
     * (`maxRequestBodySize`) is computed at boot as the LARGEST of this
     * value and every route override, plus a fixed 4 MiB margin that
     * keeps the framework's own 413 ahead of Bun's, so a generous upload
     * route never loosens the limit the kernel enforces on other routes:
     * each request is checked against its own route's effective limit
     * (route override, or this value) and rejected with
     * `413 Payload Too Large` before handlers or validation run.
     */
    readonly maxBodySize: number;

    /**
     * Trusted proxy IPs / CIDR ranges. The default (`''` / empty) means
     * NO forwarded headers are ever honoured — `request.clientIp()`
     * equals the raw socket peer, and the scheme/host/port come from the
     * server and request URL. A comma-separated string (or array) trusts
     * those proxies.
     *
     * **`'*'` trusts the direct peer unconditionally.** Only use it when
     * the app is network-isolated so that NOTHING but your load balancer
     * can open a socket to it (e.g. a private subnet + security group in
     * front of an AWS ALB whose IPs you cannot enumerate). If the app
     * port is reachable directly, `'*'` lets any client spoof their IP,
     * scheme, and host. The framework logs a warning at boot when `'*'`
     * is active.
     */
    readonly trustedProxies?: TrustedProxySetting;

    /**
     * Which `X-Forwarded-*` headers to honour once a proxy is trusted.
     * Default (`''` / empty / omitted) honours all four (`for`, `proto`,
     * `host`, `port`) — the right choice for the dominant single-LB
     * topology. Restrict it (e.g. `'for,proto'`) for chained or
     * partial-edge topologies where a downstream hop must not be allowed
     * to inject a host or port you do not expect.
     */
    readonly trustedHeaders?: string | readonly TrustedHeaderName[];

    /**
     * Allowlist of acceptable host values — Host-header-injection and
     * open-redirect hardening. When non-empty, the trusted-host firewall
     * validates EVERY request's effective host (the direct `Host` header,
     * or a trusted proxy's `X-Forwarded-Host`) and rejects a host that is
     * not in the list with `400` before the request is dispatched.
     *
     * Patterns are exact hosts (`shop.example.com`) or a leading-label
     * wildcard (`*.example.com`, which matches any subdomain such as
     * `api.example.com` but NOT the apex `example.com`), case-insensitive,
     * with no regex. Accepts a comma-separated string or an array.
     *
     * Empty (the default) disables the firewall — `request.host()` is then
     * proxy/client-asserted and unvalidated. Configure
     * this before building security-sensitive absolute URLs from the
     * request host; `request.trustedHost()` requires it.
     */
    readonly trustedHosts?: TrustedProxySetting;

    /**
     * When `true`, honour the RFC 7239 `Forwarded` header in preference to
     * the `X-Forwarded-*` family (once the direct peer is trusted).
     *
     * Enabling this is a contract with your edge proxy: it MUST send
     * `Forwarded` and STRIP the legacy `X-Forwarded-*` headers. A request
     * that carries both is rejected with `400`
     * (`ConflictingForwardedHeadersException`) rather than resolved from
     * ambiguous, potentially contradictory sources. Default `false` (use
     * the `X-Forwarded-*` family).
     */
    readonly useForwardedHeader?: boolean;

    /**
     * When `true`, honour a trusted proxy's `X-Forwarded-Prefix` as the
     * external base path. The prefix is prepended to generated URLs
     * (`request.url.full()` / `fullWithoutQuery()`, and exposed via
     * `request.url.basePath`) so links reflect the public mount point when
     * the proxy serves the app under a sub-path.
     *
     * It NEVER affects routing, `request.path`, `segments()`, or `is(...)`
     * — the proxy has already stripped the prefix before forwarding, so
     * the path the app routes on is correct as received. Default `false`.
     */
    readonly useForwardedPrefix?: boolean;

    /**
     * When `true`, fall back to nginx's non-standard `X-Real-IP` header
     * for the client IP — but ONLY when `X-Forwarded-For` is absent and
     * `for` is trusted. `X-Forwarded-For` always takes precedence when
     * present. Like every forwarded header it is gated by the
     * trusted-proxy check, so it is never read from an untrusted peer.
     *
     * Useful for nginx deployments configured with
     * `proxy_set_header X-Real-IP $remote_addr;` that do not also set
     * `X-Forwarded-For`. Default `false`.
     */
    readonly useRealIpFallback?: boolean;

    /**
     * Cap on the number of `X-Forwarded-For` (or RFC 7239 `for`) hops
     * considered when resolving the client IP. When `> 0` and a chain is
     * longer, the excess client-side (leftmost, least-trustworthy) hops
     * are ignored — bounding parsing work against a forged multi-kilobyte
     * chain. The request is NOT rejected; the hops closest to the server
     * are retained. `0` / omitted means unlimited (the default).
     */
    readonly maxForwardedForHops?: number;

    /**
     * When `true`, an HTML form can reach a `PUT`, `PATCH` or `DELETE`
     * route, which a form cannot send itself, by posting to a URL that
     * names the method in its query string:
     *
     *     <form method="post" action="/articles/1?_method=PUT">
     *
     * The request is then handled as that method everywhere: routing,
     * `request.method`, the `request.is…()` checks and CORS, which judges
     * the allowed methods against it. `request.sentMethod` is still
     * `POST`, and the request log records it beside the method. Only a
     * real `POST` is ever changed, only to one of those three methods,
     * and only from the query string, never the body.
     *
     * Default `false`, and an app with no server-rendered forms should
     * leave it off. Turn it on only once every route that changes
     * something checks a CSRF token: a form on another site can post to
     * this app without the browser asking first, so with this on such a
     * form reaches the `PUT`, `PATCH` and `DELETE` routes too. A value
     * that is not `true` or `false` fails the boot with
     * `InvalidMethodSpoofingSettingError`.
     */
    readonly allowMethodSpoofing?: boolean;

    /**
     * Request ids: whether the server gives each request an id, and where
     * the id is shown to the client (the `X-Request-Id` response header,
     * and error responses). OPTIONAL: omit it and every request has an id
     * that is shown in both places. See {@link HttpRequestIdConfigShape}
     * for each setting. Whether log records carry the id is
     * `logging.processors.requestId`.
     */
    readonly requestId?: HttpRequestIdConfigShape;

    /**
     * Cookie subsystem settings — the encryption toggle, the plaintext
     * exception list, secure-by-default attributes, and
     * the per-cookie size budget. OPTIONAL: when absent, secure defaults apply
     * (cookies are encrypted, `HttpOnly`, `SameSite=Lax`, and `Secure` in
     * production). See {@link HttpCookieConfigShape}.
     */
    readonly cookies?: HttpCookieConfigShape;

    /**
     * Bracket-notation expansion limits for form bodies and query strings — the two
     * denial-of-service guards for the nested-input parser (`user[name]` → `{ user: { name } }`,
     * `tags[]` → an array). OPTIONAL: when the block (or a key) is absent, secure defaults apply
     * (`maxDepth` 16, `maxFields` 1000). Expansion itself is always on; these only bound it. A
     * breach is rejected with `400 malformed_input`. A non-positive / non-integer value fails the
     * boot with `InvalidExpansionLimitError`.
     */
    readonly bracketExpansion?: {
        /** Maximum nesting depth per key (`a[b][c]` = 3). Default 16. */
        readonly maxDepth?: number;
        /** Maximum number of input entries (fields) processed. Default 1000. */
        readonly maxFields?: number;
    };

    /**
     * Limits on the shape of a JSON request body, checked as soon as it is
     * parsed, before any input transform, the prototype-key check or the
     * handler walks it. A body inside `maxBodySize` can still nest deeply
     * or hold millions of values, and every walk of it costs time on the
     * server's one thread. OPTIONAL: when the block (or a key) is absent,
     * the defaults apply (`maxDepth` 64, `maxValues` 100000). A body past
     * either is refused with `400 malformed_input`. A value that is not a
     * positive whole number fails the boot with `InvalidJsonBodyLimitError`.
     */
    readonly jsonBody?: {
        /** The most arrays and objects nested one inside another (`[[1]]` is 2). Default 64. */
        readonly maxDepth?: number;
        /** The most values in the body, every array, object, string, number, boolean and null counted. Default 100000. */
        readonly maxValues?: number;
    };

    /**
     * Response-streaming settings — currently the SSE heartbeat interval
     * for `response.eventStream()`. OPTIONAL: when absent, the framework
     * default applies (15000 ms, safely below Nginx's 60-second default
     * `proxy_read_timeout`). See {@link HttpStreamingConfigShape}.
     */
    readonly streaming?: HttpStreamingConfigShape;

    /**
     * Default security response headers, stamped set-if-absent on EVERY
     * response at finalisation (success, error renders, 404/405, HEAD,
     * streamed and SSE responses alike). OPTIONAL: when the block (or a
     * key) is absent, secure defaults apply — `X-Content-Type-Options:
     * nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy:
     * strict-origin-when-cross-origin`, and `X-XSS-Protection: 0`. HSTS,
     * CSP, and Permissions-Policy are OFF until configured — HSTS in
     * particular is opt-in because it pins browsers to HTTPS for a chosen
     * duration, a deployment promise the framework never makes on the
     * app's behalf. Each key accepts `false` or `null` to disable exactly
     * that header; routes opt out entirely with
     * `.withoutSecurityHeaders()` (per-route only — a group-level call
     * throws), and a handler-set header always wins over the stamp,
     * preserved onto the route's error renders too. A
     * present-but-malformed value fails the boot with
     * `InvalidSecurityHeadersConfigError`. See
     * {@link HttpSecurityHeadersConfigShape}.
     */
    readonly securityHeaders?: HttpSecurityHeadersConfigShape;
};

/**
 * The trusted-proxy slice of {@link HttpConfigShape} — exactly the keys
 * `TrustedProxyConfiguration.fromConfig` consumes. Proxy-policy
 * consumers accept this narrower shape so they (and their tests) never
 * depend on unrelated required keys like `maxBodySize`; the full
 * config-file object remains assignable to it.
 */
export type TrustedProxyConfigShape = Pick<
    HttpConfigShape,
    | "trustedProxies"
    | "trustedHeaders"
    | "trustedHosts"
    | "useForwardedHeader"
    | "useForwardedPrefix"
    | "useRealIpFallback"
    | "maxForwardedForHops"
>;
