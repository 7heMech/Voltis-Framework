import type { XFrameOption } from "@voltis/modules/Http/SecurityHeaders/Enums/XFrameOption";
import type { ReferrerPolicy } from "@voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";
import type { SecurityHeaderName } from "@voltis/modules/Http/SecurityHeaders/Enums/SecurityHeaderName";

/**
 * The optional `securityHeaders` block of `config/http.ts` — read as
 * `http.securityHeaders.*`. This is a type home, NOT a new config file or
 * namespace: it nests under the already-required `config/http.ts` exactly
 * as the `cookies` and `streaming` blocks do, so the security-header
 * defaults introduce no new required boot file. Surfaced on the public
 * `HttpConfigShape` as the optional `securityHeaders` key; reachable in
 * userland as `HttpConfigShape['securityHeaders']`.
 *
 * Every key uniformly accepts `false | null | <value form>`: absent means
 * the key's default applies, `false` and `null` both disable exactly that
 * header, and the value form replaces the default. Four headers are ON
 * with zero config (`contentTypeOptions`, `frameOptions`,
 * `referrerPolicy`, `xssProtection`); three are OFF until configured
 * (`hsts`, `contentSecurityPolicy`, `permissionsPolicy`). A
 * present-but-malformed value fails the boot with
 * `InvalidSecurityHeadersConfigError` — never a silently skipped header.
 */
export type HttpSecurityHeadersConfigShape = {
    /**
     * `X-Content-Type-Options`. Default on (`'nosniff'` — the header's only
     * defined value): browsers must trust the declared `Content-Type` and
     * never sniff a response into a different type.
     */
    readonly contentTypeOptions?: false | null | "nosniff";

    /**
     * `X-Frame-Options`. Default `'SAMEORIGIN'`; `'DENY'` blocks all
     * framing. Origin-scoped framing grants belong to CSP
     * `frame-ancestors` via {@link contentSecurityPolicy}.
     */
    readonly frameOptions?: false | null | XFrameOption;

    /**
     * `Referrer-Policy`. Default `'strict-origin-when-cross-origin'` —
     * full referrers same-origin, origin-only cross-origin, nothing on
     * HTTPS→HTTP downgrades.
     */
    readonly referrerPolicy?: false | null | ReferrerPolicy;

    /**
     * `X-XSS-Protection`. Default on (`'0'` — the only accepted value):
     * explicitly disables the legacy browser XSS auditor, whose filtering
     * modes introduced vulnerabilities of their own. Modern browsers have
     * removed the auditor; `'0'` pins the safe behaviour on older ones.
     */
    readonly xssProtection?: false | null | "0";

    /**
     * `Strict-Transport-Security`. **OFF by default — HSTS is opt-in.**
     * Unlike the four browser-behaviour defaults above, HSTS makes a
     * durable promise about your deployment: "this host is HTTPS-only for
     * the next `max-age` seconds". The framework never makes that promise
     * on your behalf — an app that has not said it serves HTTPS must not
     * pin browsers to HTTPS.
     *
     * Enable it once HTTPS is genuinely in place by setting the options
     * object — `hsts: {}` takes the standard policy (one year,
     * `includeSubDomains`); see {@link HttpSecurityHeadersHstsConfigShape}
     * for the settings and the cross-subdomain reach of `includeSubDomains`.
     * When enabled the header is emitted ONLY on responses to secure
     * requests (`request.secure()`); behind a TLS-terminating proxy this
     * requires `trustedProxies` so `X-Forwarded-Proto` is honoured, and
     * the boot warns when an enabled HSTS can never fire.
     */
    readonly hsts?: false | null | HttpSecurityHeadersHstsConfigShape;

    /**
     * `Content-Security-Policy`. Default off — a CSP is app-specific and a
     * framework-imposed one would break real apps. When configured, the
     * policy string is emitted as written, with one exception: each
     * `{csp-nonce}` in it is replaced, per response, with that request's
     * nonce (see {@link HttpSecurityHeadersCspConfigShape}). `reportOnly`
     * switches the header name to `Content-Security-Policy-Report-Only`.
     */
    readonly contentSecurityPolicy?: false | null | HttpSecurityHeadersCspConfigShape;

    /**
     * `Permissions-Policy`. Default off. When configured, the exact policy
     * string is emitted verbatim (e.g. `'camera=(), microphone=()'`).
     */
    readonly permissionsPolicy?: false | null | string;
};

/**
 * The `hsts` options object — its presence is what ENABLES HSTS. Absent
 * keys take the defaults shown on each field; `maxAgeSeconds: null`
 * switches the header off entirely (no policy exists without a max-age),
 * and `null` on a boolean option reads as that option off.
 */
export type HttpSecurityHeadersHstsConfigShape = {
    /**
     * `max-age` in seconds — how long browsers remember to force HTTPS.
     * Default 31536000 (one year). `0` is valid and tells browsers to
     * forget a previously-set policy. Must be a non-negative safe integer.
     */
    readonly maxAgeSeconds?: number | null;

    /**
     * Apply the policy to all subdomains too. Default `true` within an
     * enabled policy — **understand the blast radius before serving it
     * from an apex domain**: every visitor's browser will refuse plain
     * HTTP on EVERY `*.your-domain` for `maxAgeSeconds`, including
     * sibling services you may not own or control. A legacy HTTP
     * subdomain goes dark for every visitor who has hit this app, and the
     * only rollback is serving `max-age=0` over HTTPS from this host and
     * waiting for each browser to revisit. Set it to `false` when sibling
     * subdomains are not uniformly HTTPS.
     */
    readonly includeSubDomains?: boolean | null;

    /**
     * Advertise eligibility for browsers' built-in HSTS preload list.
     * Default `false`. Opt in only deliberately: preloading is effectively
     * irreversible (removal from shipped browser lists takes months), and
     * the list requires `includeSubDomains` with a `max-age` of at least
     * one year — the boot warns when those preconditions are not met.
     */
    readonly preload?: boolean | null;
};

/**
 * The `contentSecurityPolicy` options object. `policy: null` switches the
 * header off (no CSP exists without a policy string).
 */
export type HttpSecurityHeadersCspConfigShape = {
    /**
     * The policy string (e.g. `"default-src 'self'"`), emitted as written
     * unless it holds the `{csp-nonce}` placeholder.
     *
     * Write a nonce source as `'nonce-{csp-nonce}'`, quotes included:
     * `"script-src 'self' 'nonce-{csp-nonce}'"`. Each response then carries a
     * fresh random nonce in place of `{csp-nonce}`, and the same nonce is
     * written on every `<script>`, `<style>` and stylesheet or module
     * `<link>` tag a view's own templates emit, so those run and injected
     * ones do not. `context.cspNonce` reads it for HTML built by hand. The
     * placeholder anywhere else in the policy fails the boot.
     */
    readonly policy: string | null;

    /**
     * Emit as `Content-Security-Policy-Report-Only` instead of the
     * enforcing header — violations are reported (if a reporting endpoint
     * is configured in the policy) but never blocked. Default `false`;
     * `null` reads as off (enforcing).
     */
    readonly reportOnly?: boolean | null;
};

/**
 * One precomputed header the stamper emits as it is, apart from a
 * content security policy that holds the nonce placeholder.
 */
export type SecurityHeaderPair = {
    readonly name: SecurityHeaderName;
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
 * (`null` when not opted in) kept separate because its emission is gated
 * on the request being secure, and whether the content security policy
 * among the pairs holds the nonce placeholder, which the stamper then
 * replaces on every response.
 */
export type NormalisedSecurityHeadersPolicy = {
    readonly headers: readonly SecurityHeaderPair[];
    readonly hsts: NormalisedHstsPolicy | null;
    readonly contentSecurityPolicyUsesNonce: boolean;
};
