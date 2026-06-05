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
 * The `trustedProxies` config value.
 *
 * A plain string is treated as a comma-separated list of IPs / CIDR
 * ranges (e.g. `'10.0.0.0/8,192.168.1.1'`); the framework owns the
 * parsing, so userland config never needs its own split helpers. The
 * sentinel `'*'` trusts whatever peer connects — see the JSDoc on
 * {@link HttpConfigShape.trustedProxies}. An array form is also accepted
 * for programmatic configuration.
 */
export type TrustedProxySetting = string | readonly string[];

export type HttpConfigShape = {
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
     * RESERVED — not yet implemented. Allowlist of acceptable host
     * values for Host-header-injection hardening. When populated (in a
     * future release), a forwarded/absolute host outside the list will
     * be rejected and the local host used instead. Leave unset.
     */
    readonly trustedHosts?: readonly string[];

    /**
     * RESERVED — not yet implemented. When `true` (in a future release),
     * the RFC 7239 `Forwarded` header will be honoured in preference to
     * the `X-Forwarded-*` family. Leave unset.
     */
    readonly trustForwardedHeader?: boolean;

    /**
     * RESERVED — not yet implemented. `X-Forwarded-Prefix` / base-path
     * support. Leave unset.
     */
    readonly trustedPrefixHeader?: boolean;
};
