import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { NormalisedSecurityHeadersPolicy } from "@voltis/modules/Http/SecurityHeaders/Config/SecurityHeadersConfig";
import { SecurityHeadersConfigurationNormaliser } from "@voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { RouteSecurityHeadersMode } from "@voltis/modules/Http/SecurityHeaders/Enums/RouteSecurityHeadersMode";
import type { RouteSecurityHeadersDefinition } from "@voltis/modules/Http/SecurityHeaders/Types/RouteSecurityHeaders";

// Context state key carrying the matched route's security-headers metadata
// from dispatch to finalisation — the `corsRequestStateKey` pattern. The
// kernel has no route-metadata access at finalisation (the resolve result is
// local to `handle()`), and the state map deliberately survives the error
// path's `response.reset()`, so a route-level opt-out covers the route's
// error renders too.
const securityHeadersRouteStateKey = "__voltis_security_headers_route_state__";

/**
 * Stamps the framework's default security response headers at response
 * finalisation. Holds the frozen policy the configuration normaliser
 * produced at boot and applies it **set-if-absent**: a header the handler
 * (or any middleware) already wrote is never overwritten, which is the
 * per-header override mechanism — `.withoutSecurityHeaders()` on a route
 * is the full opt-out.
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
    private static readonly HSTS_HEADER_NAME = "Strict-Transport-Security";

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
     * The finalisation-step stamp. Runs on every response the kernel
     * funnels through `finaliseResponse` — success, error renders, 404/405,
     * HEAD, streamed and SSE responses alike. Safe on every error path:
     * `request.secure()` resolves via `ForwardedHeaderResolver`, which
     * never throws.
     */
    public stampResponse(context: Context, response: HttpResponse): void
    {
        const routeState = context.get<RouteSecurityHeadersDefinition>(securityHeadersRouteStateKey);

        if (routeState !== undefined && routeState.mode === RouteSecurityHeadersMode.DISABLED)
        {
            return;
        }

        this.applyToHeaders(response.headers, context.request.secure());
    }

    /**
     * The transport-usable core: set-if-absent over the policy's pairs,
     * then HSTS when the connection is secure. Exposed separately so
     * responses built outside the kernel (the server's drain-guard 503 and
     * last-resort 500) carry the same hardening, gated on the server's
     * bound scheme since no request context exists there.
     */
    public applyToHeaders(headers: Headers, isSecure: boolean): void
    {
        for (const headerPair of this.policy.headers)
        {
            if (headers.has(headerPair.name) === false)
            {
                headers.set(headerPair.name, headerPair.value);
            }
        }

        const hstsPolicy = this.policy.hsts;

        if (isSecure && hstsPolicy !== null && headers.has(SecurityHeaderStamper.HSTS_HEADER_NAME) === false)
        {
            headers.set(SecurityHeaderStamper.HSTS_HEADER_NAME, hstsPolicy.value);
        }
    }
}
