import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

/**
 * Worked examples of the default security response headers. The interesting
 * part of each action is the RESPONSE HEADERS, not the body — `curl -i` the
 * routes to watch the defaults, the per-route opt-out, and a handler
 * override in action.
 */
export class SecurityHeadersControllerDefinition extends Controller
{
    public static readonly displayName: string = 'SecurityHeadersController';

    /**
     * An ordinary route: finalisation stamps the configured policy from
     * `config/http.ts` (`securityHeaders` — the framework defaults when the
     * block is omitted). `curl -i http://localhost:3000/security`.
     */
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.json({
            route: 'security.index',
            lookFor: [
                'X-Content-Type-Options: nosniff',
                'X-Frame-Options: SAMEORIGIN',
                'Referrer-Policy: strict-origin-when-cross-origin',
                'X-XSS-Protection: 0',
                'Permissions-Policy: camera=(), microphone=(), geolocation=() — configured in config/http.ts',
                'Strict-Transport-Security — only when the request resolves as secure (see the trusted-proxy docs)',
            ],
        });
    }

    /**
     * The per-route FULL opt-out: `.withoutSecurityHeaders()` suppresses the
     * whole set — for a response whose complete header surface a downstream
     * system owns (a machine-consumed endpoint where framework-authored
     * headers are unwanted bytes). Do not reach for this to solve a framing
     * problem: only `X-Frame-Options` blocks embedding, so override that one
     * header (see `override` below) or grant specific origins with CSP
     * `frame-ancestors` — and keep `nosniff` and the rest.
     */
    public async bare(context: Context): Promise<HttpResponse>
    {
        return context.response.json({
            route: 'security.bare',
            lookFor: ['none of the security headers — this route opted out of the whole set'],
        });
    }

    /**
     * The per-header override: the stamp is set-if-absent, so a handler-set
     * `X-Frame-Options` wins while every other default still applies.
     */
    public async override(context: Context): Promise<HttpResponse>
    {
        return context.response
            .setHeader('X-Frame-Options', 'DENY')
            .json({
                route: 'security.override',
                lookFor: ['X-Frame-Options: DENY (handler-set) — the siblings keep their defaults'],
            });
    }
}

export const SecurityHeadersController = bindController(SecurityHeadersControllerDefinition);
