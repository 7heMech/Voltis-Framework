import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type {
    NormalisedSecurityHeadersPolicy,
    SecurityHeaderPair,
} from "#voltis/modules/Http/SecurityHeaders/Config/SecurityHeadersConfig";
import { ContentSecurityPolicyNonce } from "#voltis/modules/Http/SecurityHeaders/ContentSecurityPolicyNonce";
import {
    FrontEndDevelopmentServerPolicyWidener,
} from "#voltis/modules/Http/SecurityHeaders/FrontEndDevelopmentServerPolicyWidener";
import { SecurityHeadersConfigurationNormaliser } from "#voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { SecurityHeaderName } from "#voltis/modules/Http/SecurityHeaders/Enums/SecurityHeaderName";
import { RouteSecurityHeadersMode } from "#voltis/modules/Http/SecurityHeaders/Enums/RouteSecurityHeadersMode";
import type { RouteSecurityHeadersDefinition } from "#voltis/modules/Http/SecurityHeaders/Types/RouteSecurityHeaders";

// Context state key carrying the matched route's security-headers metadata
// from dispatch to finalisation — the `corsRequestStateKey` pattern. The
// kernel has no route-metadata access at finalisation (the resolve result is
// local to `handle()`), and the state map deliberately survives the error
// path's `response.reset()`, so a route-level opt-out covers the route's
// error renders too.
const securityHeadersRouteStateKey = "__voltis_security_headers_route_state__";

// Context state key carrying the security-family header values captured off
// the response immediately before an error path's `response.reset()`. The
// state map survives the reset while the Headers instance does not, so the
// finalisation stamp can restore what the app had already written onto the
// error render.
const preservedSecurityHeadersStateKey = "__voltis_security_headers_preserved_values__";

/**
 * Stamps the framework's default security response headers at response
 * finalisation. Holds the frozen policy the configuration normaliser
 * produced at boot and applies it **set-if-absent**: a header the handler
 * (or any middleware) already wrote is never overwritten, which is the
 * per-header override mechanism — `.withoutSecurityHeaders()` on a route
 * is the full opt-out.
 *
 * The override mechanism holds on error paths too: the kernel captures any
 * security-family values already written to the response immediately before
 * each `response.reset()` (via `preserveSecurityHeadersBeforeReset`), and
 * the stamp restores them set-if-absent — a handler that tightened a header
 * keeps that value on its own error response instead of downgrading to the
 * configured policy.
 *
 * A content security policy is the one value that is not always stamped
 * as configured, in two cases. A policy that holds the `{csp-nonce}`
 * placeholder has it replaced with the request's nonce, the same one its
 * views write on their tags. And while a Vite development server is
 * running, which happens in development only, the policy is given that
 * server's origin, so the page can load its front end from it. Outside
 * those two cases a policy is stamped exactly as written, and a policy a
 * handler wrote on the response itself is never changed.
 *
 * HSTS is kept apart from the unconditional pairs because its emission is
 * gated on the request being secure (`request.secure()`); browsers ignore
 * `Strict-Transport-Security` on plain-HTTP responses. Requests with no
 * route state (404/405, preflights, the automatic OPTIONS courtesy,
 * pre-route failures) always receive the defaults — absence of a matched
 * route never means absence of hardening.
 */
export class SecurityHeaderStamper
{
    private readonly policy: NormalisedSecurityHeadersPolicy;

    public constructor(policy: NormalisedSecurityHeadersPolicy)
    {
        this.policy = policy;
    }

    /**
     * A stamper carrying the secure defaults (no `securityHeaders` config
     * block) — the fallback for headless and test kernels, mirroring what
     * a zero-config production boot produces.
     */
    public static withDefaultPolicy(): SecurityHeaderStamper
    {
        return new SecurityHeaderStamper(new SecurityHeadersConfigurationNormaliser().normalise(undefined));
    }

    /**
     * Whether the configured content security policy holds the nonce
     * placeholder, and so whether a page's tags need the request's nonce
     * written on them to be allowed by it.
     */
    public get policyUsesNonce(): boolean
    {
        return this.policy.contentSecurityPolicyUsesNonce;
    }

    /**
     * The `Referrer-Policy` value stamped on responses, or `null` when
     * the header is turned off and the browser's own default applies.
     */
    public get referrerPolicy(): string | null
    {
        const referrerPolicyHeader = this.policy.headers
            .find((header) => header.name === SecurityHeaderName.ReferrerPolicy);

        return referrerPolicyHeader === undefined ? null : referrerPolicyHeader.value;
    }

    /**
     * Records the matched route's security-headers metadata on the request
     * context so `stampResponse` can honour a `.withoutSecurityHeaders()`
     * opt-out at finalisation. Called by the kernel once a route matches;
     * never called for unmatched requests, which therefore stamp defaults.
     */
    public prepareRequestState(context: Context, routeSecurityHeaders: RouteSecurityHeadersDefinition): void
    {
        context.set(securityHeadersRouteStateKey, routeSecurityHeaders);
    }

    /**
     * Captures the security-family header values already written to the
     * response — by the handler, a middleware, or an earlier render — into
     * context state, so `stampResponse` can restore them after the error
     * path's `response.reset()` wipes the Headers instance. The kernel
     * calls this immediately before every reset.
     *
     * Only the names in {@link SecurityHeaderName} are captured:
     * preservation restores the app's own hardening choices onto the error
     * render, never arbitrary response state — everything else the reset
     * discards stays discarded. On repeated captures (cascading failures)
     * the newest value wins per header, and a header only an earlier
     * capture saw is kept.
     */
    public preserveSecurityHeadersBeforeReset(context: Context, response: HttpResponse): void
    {
        const previouslyPreserved = context.get<Record<string, string>>(preservedSecurityHeadersStateKey);
        const preservedValues: Record<string, string> = { ...(previouslyPreserved ?? {}) };

        for (const headerName of Object.values(SecurityHeaderName))
        {
            const writtenValue = response.headers.get(headerName);

            if (writtenValue !== null)
            {
                preservedValues[headerName] = writtenValue;
            }
        }

        if (Object.keys(preservedValues).length === 0)
        {
            return;
        }

        context.set(preservedSecurityHeadersStateKey, Object.freeze(preservedValues));
    }

    /**
     * The finalisation-step stamp. Runs on every response the kernel
     * funnels through `finaliseResponse` — success, error renders, 404/405,
     * HEAD, streamed and SSE responses alike. Safe on every error path:
     * `request.secure()` resolves via `ForwardedHeaderResolver`, which
     * never throws.
     *
     * Order matters: values preserved from before an error reset are
     * restored FIRST, set-if-absent, so an error render's own writes still
     * win over the failed response's. The restore runs even for a
     * `.withoutSecurityHeaders()` route — preserved values are the app's
     * own writes, not framework policy, and the opt-out only suppresses the
     * policy stamp that follows.
     *
     * `frontEndDevelopmentServerOrigin` is the origin of the Vite
     * development server pages are loading their front end from, which
     * the content security policy is widened to reach, or `null` when
     * there is none.
     */
    public stampResponse(
        context: Context,
        response: HttpResponse,
        frontEndDevelopmentServerOrigin: string | null = null
    ): void
    {
        this.restorePreservedSecurityHeaders(context, response.headers);

        const routeState = context.get<RouteSecurityHeadersDefinition>(securityHeadersRouteStateKey);

        if (routeState !== undefined && routeState.mode === RouteSecurityHeadersMode.DISABLED)
        {
            return;
        }

        const readRequestNonce = (): string =>
        {
            return context.cspNonce;
        };

        // HSTS is the one header that depends on whether the request was
        // secure, and working that out parses the request's URL and its
        // peer's address, so it is done only when HSTS can be sent.
        const isSecure = this.policy.hsts !== null && context.request.secure();

        this.applyPolicy(response.headers, isSecure, readRequestNonce, frontEndDevelopmentServerOrigin);
    }

    /**
     * The transport-usable core: set-if-absent over the policy's pairs,
     * then HSTS when the connection is secure. Exposed separately so
     * responses built outside the kernel (the server's drain-guard 503 and
     * last-resort 500) carry the same hardening, gated on the server's
     * bound scheme since no request context exists there. With no request
     * there is no request's nonce either, so a policy that uses one is
     * stamped with a nonce made for that response, which no tag carries.
     * `frontEndDevelopmentServerOrigin` is as `stampResponse` takes
     * it.
     */
    public applyToHeaders(
        headers: Headers,
        isSecure: boolean,
        frontEndDevelopmentServerOrigin: string | null = null
    ): void
    {
        this.applyPolicy(headers, isSecure, ContentSecurityPolicyNonce.generate, frontEndDevelopmentServerOrigin);
    }

    /**
     * `readNonce` is called only when the policy uses the nonce and its
     * header is about to be set, so a request whose policy has no
     * placeholder never makes one.
     */
    private applyPolicy(
        headers: Headers,
        isSecure: boolean,
        readNonce: () => string,
        frontEndDevelopmentServerOrigin: string | null
    ): void
    {
        for (const headerPair of this.policy.headers)
        {
            if (headers.has(headerPair.name) === false)
            {
                headers.set(headerPair.name, this.valueToStamp(headerPair, readNonce, frontEndDevelopmentServerOrigin));
            }
        }

        const hstsPolicy = this.policy.hsts;

        if (isSecure && hstsPolicy !== null && headers.has(SecurityHeaderName.StrictTransportSecurity) === false)
        {
            headers.set(SecurityHeaderName.StrictTransportSecurity, hstsPolicy.value);
        }
    }

    private valueToStamp(
        headerPair: SecurityHeaderPair,
        readNonce: () => string,
        frontEndDevelopmentServerOrigin: string | null
    ): string
    {
        const isContentSecurityPolicy = headerPair.name === SecurityHeaderName.ContentSecurityPolicy
            || headerPair.name === SecurityHeaderName.ContentSecurityPolicyReportOnly;

        if (isContentSecurityPolicy === false)
        {
            return headerPair.value;
        }

        // Widened before the nonce goes in: the widening reads the
        // policy by its directives, and the placeholder is one of a
        // directive's sources like any other.
        const policy = frontEndDevelopmentServerOrigin === null
            ? headerPair.value
            : FrontEndDevelopmentServerPolicyWidener.widen(headerPair.value, frontEndDevelopmentServerOrigin);

        return this.policy.contentSecurityPolicyUsesNonce
            ? policy.replaceAll(SecurityHeadersConfigurationNormaliser.NONCE_PLACEHOLDER, readNonce())
            : policy;
    }

    /**
     * Re-applies the values `preserveSecurityHeadersBeforeReset` captured,
     * set-if-absent — a header the current (error) render wrote explicitly
     * always beats the value preserved off the response it replaced.
     */
    private restorePreservedSecurityHeaders(context: Context, headers: Headers): void
    {
        const preservedValues = context.get<Record<string, string>>(preservedSecurityHeadersStateKey);

        if (preservedValues === undefined)
        {
            return;
        }

        for (const [headerName, preservedValue] of Object.entries(preservedValues))
        {
            if (headers.has(headerName) === false)
            {
                headers.set(headerName, preservedValue);
            }
        }
    }
}
