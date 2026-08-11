import type { XFrameOption } from "@voltis/modules/Http/SecurityHeaders/Enums/XFrameOption";
import type { ReferrerPolicy } from "@voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";

/**
 * The optional `securityHeaders` block of `config/http.ts` — read as
 * `http.securityHeaders.*`. This is a type home, NOT a new config file or
 * namespace: it nests under the already-required `config/http.ts` exactly
 * as the `cookies` and `streaming` blocks do, so the security-header
 * defaults introduce no new required boot file. Surfaced on the public
 * `HttpConfigShape` as the optional `securityHeaders` key; reachable in
 * userland as `HttpConfigShape['securityHeaders']`.
 *
 * Every key is uniformly `false | <value form>`: absent means the secure
 * default applies, `false` disables exactly that header, and the value
 * form replaces the default. A present-but-malformed value fails the boot
 * with `InvalidSecurityHeadersConfigError` — never a silently skipped
 * header.
 */
export type HttpSecurityHeadersConfigShape = {
    /**
     * `X-Content-Type-Options`. Default on (`'nosniff'` — the header's only
     * defined value): browsers must trust the declared `Content-Type` and
     * never sniff a response into a different type.
     */
    readonly contentTypeOptions?: false | "nosniff";

    /**
     * `X-Frame-Options`. Default `'SAMEORIGIN'`; `'DENY'` blocks all
     * framing. Origin-scoped framing grants belong to CSP
     * `frame-ancestors` via {@link contentSecurityPolicy}.
     */
    readonly frameOptions?: false | XFrameOption;

    /**
     * `Referrer-Policy`. Default `'strict-origin-when-cross-origin'` —
     * full referrers same-origin, origin-only cross-origin, nothing on
     * HTTPS→HTTP downgrades.
     */
    readonly referrerPolicy?: false | ReferrerPolicy;

    /**
     * `X-XSS-Protection`. Default on (`'0'` — the only accepted value):
     * explicitly disables the legacy browser XSS auditor, whose filtering
     * modes introduced vulnerabilities of their own. Modern browsers have
     * removed the auditor; `'0'` pins the safe behaviour on older ones.
     */
    readonly xssProtection?: false | "0";

    /**
     * `Strict-Transport-Security`. Default on with
     * `max-age=31536000; includeSubDomains`, emitted ONLY on responses to
     * secure requests (`request.secure()`) — HSTS over plain HTTP is
     * ignored by browsers. Behind a TLS-terminating proxy this requires
     * `trustedProxies` to be configured so `X-Forwarded-Proto` is
     * honoured; the boot warns when HSTS is enabled but can never fire.
     */
    readonly hsts?: false | HttpSecurityHeadersHstsConfigShape;

    /**
     * `Content-Security-Policy`. Default off — a CSP is app-specific and a
     * framework-imposed one would break real apps. When configured, the
     * exact policy string is emitted verbatim; `reportOnly` switches the
     * header name to `Content-Security-Policy-Report-Only`.
     */
    readonly contentSecurityPolicy?: false | HttpSecurityHeadersCspConfigShape;

    /**
     * `Permissions-Policy`. Default off. When configured, the exact policy
     * string is emitted verbatim (e.g. `'camera=(), microphone=()'`).
     */
    readonly permissionsPolicy?: false | string;
};

/**
 * The `hsts` options object. Absent keys take the secure defaults shown on
 * each field.
 */
export type HttpSecurityHeadersHstsConfigShape = {
    /**
     * `max-age` in seconds — how long browsers remember to force HTTPS.
     * Default 31536000 (one year). `0` is valid and tells browsers to
     * forget a previously-set policy. Must be a non-negative safe integer.
     */
    readonly maxAgeSeconds?: number;

    /** Apply the policy to all subdomains too. Default `true`. */
    readonly includeSubDomains?: boolean;

    /**
     * Advertise eligibility for browsers' built-in HSTS preload list.
     * Default `false`. Opt in only deliberately: preloading is effectively
     * irreversible (removal from shipped browser lists takes months), and
     * the list requires `includeSubDomains` with a `max-age` of at least
     * one year — the boot warns when those preconditions are not met.
     */
    readonly preload?: boolean;
};

/** The `contentSecurityPolicy` options object. */
export type HttpSecurityHeadersCspConfigShape = {
    /** The policy string, emitted verbatim (e.g. `"default-src 'self'"`). */
    readonly policy: string;

    /**
     * Emit as `Content-Security-Policy-Report-Only` instead of the
     * enforcing header — violations are reported (if a reporting endpoint
     * is configured in the policy) but never blocked. Default `false`.
     */
    readonly reportOnly?: boolean;
};

/** One precomputed header the stamper emits verbatim. */
export type SecurityHeaderPair = {
    readonly name: string;
    readonly value: string;
};

/**
 * The resolved HSTS settings. `value` is the prebuilt header value the
 * stamper emits; the individual fields exist so boot-time diagnostics (the
 * preload-preconditions warning) can inspect the policy without parsing
 * the string back apart.
 */
export type NormalisedHstsPolicy = {
    readonly value: string;
    readonly maxAgeSeconds: number;
    readonly includeSubDomains: boolean;
    readonly preload: boolean;
};

/**
 * The frozen artefact `SecurityHeadersConfigurationNormaliser` produces at
 * boot and `SecurityHeaderStamper` consumes per response: the
 * unconditional header pairs in emission order, plus the HSTS policy
 * (`null` when disabled) kept separate because its emission is gated on
 * the request being secure.
 */
export type NormalisedSecurityHeadersPolicy = {
    readonly headers: readonly SecurityHeaderPair[];
    readonly hsts: NormalisedHstsPolicy | null;
};
