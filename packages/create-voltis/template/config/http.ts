import { env } from 'voltis/config';
import { ByteSize } from 'voltis/utilities';
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
    /**
     * Maximum request body size in bytes (default 16 MiB) — the framework's
     * request-body cap and the only required value in this file. Oversized
     * bodies are rejected with 413 Payload Too Large before handlers or
     * validation run. Routes may override with .maxBodySize(...) (stricter
     * or larger); the Bun transport ceiling is set a fixed margin above the
     * largest route override at boot.
     */
    maxBodySize: env<number>('HTTP_MAX_BODY_SIZE', ByteSize.mebibytes(16)),

    /**
     * '' (default) => direct-connection mode: no proxies trusted, forwarded
     * headers ignored, clientIp == the raw socket peer. A comma-separated
     * list of IPs/CIDRs (e.g. '10.0.0.0/8,192.168.1.1') trusts those
     * proxies; '*' trusts the direct peer (use ONLY when the app is
     * network-isolated so nothing but your load balancer can connect).
     */
    trustedProxies: env<string>('TRUSTED_PROXIES', ''),

    /**
     * '' => honour all four (for, proto, host, port) once a proxy is
     * trusted. Restrict (e.g. 'for,proto') for chained/partial-edge
     * topologies where a downstream hop must not inject a host or port.
     */
    trustedHeaders: env<string>('TRUSTED_PROXY_HEADERS', ''),

    /**
     * Host-injection / open-redirect hardening. '' (default) disables the
     * trusted-host firewall. A comma-separated allowlist (e.g.
     * 'example.com,*.example.com') validates every request's effective Host
     * (direct or via X-Forwarded-Host) and rejects a non-matching host with
     * 400. '*.example.com' matches any subdomain, but not the apex.
     * TODO (before launch): set TRUSTED_HOSTS to the hosts your app answers on.
     */
    trustedHosts: env<string>('TRUSTED_HOSTS', ''),

    /**
     * true => honour the RFC 7239 `Forwarded` header instead of the legacy
     * X-Forwarded-* family. The edge proxy must then send Forwarded AND
     * strip X-Forwarded-* — a request carrying both is rejected with 400.
     */
    useForwardedHeader: env<boolean>('TRUSTED_PROXY_FORWARDED', false),

    /**
     * true => honour a trusted proxy's X-Forwarded-Prefix as the external
     * base path, prepended to request.url.full() / request.url.basePath.
     * Never affects routing or request.path (the proxy strips it first).
     */
    useForwardedPrefix: env<boolean>('TRUSTED_PROXY_PREFIX', false),

    /**
     * true => fall back to nginx's X-Real-IP for the client IP when
     * X-Forwarded-For is absent. X-Forwarded-For always wins when present.
     */
    useRealIpFallback: env<boolean>('TRUSTED_PROXY_REAL_IP', false),

    /**
     * 0 (default) => unlimited. > 0 caps how many X-Forwarded-For / `for`
     * hops are considered, ignoring excess client-side padding (DoS guard).
     */
    maxForwardedForHops: env<number>('TRUSTED_PROXY_MAX_HOPS', 0),

    /**
     * Off (default) => a request is always handled as the method it was sent
     * with. true lets an HTML form, which can send only GET and POST, reach a
     * PUT, PATCH or DELETE route by posting to a URL that names the method:
     *
     *     <form method="post" action="/articles/1?_method=PUT">
     *
     * Only a real POST is changed, and only to those three methods. It is
     * safe for routes in the web group, whose CSRF check judges a request
     * by the method it is handled as and refuses a form another site
     * posts. A route outside that group has no such check: a form on
     * another site can post to it without the browser asking first, and
     * with this on it reaches that route's PUT, PATCH and DELETE too. The
     * same in every environment, so it has no env var.
     */
    allowMethodSpoofing: false,

    /**
     * Request ids. OPTIONAL — omit this whole block and these same defaults
     * apply. Every request is given an id, a random UUID read as request.id
     * or context.requestId, so that a response a visitor reports can be
     * matched to what the server logged. The same in every environment, so
     * the block has no env vars.
     */
    requestId: {
        /**
         * false => no request has an id, so nothing below is sent and no
         * log record of a request carries one. Turn it off when something
         * in front of the app already identifies each request.
         */
        enabled: true,

        /**
         * Send the id on every response, as the X-Request-Id header. A
         * value your own code set on a response is left alone.
         */
        responseHeader: true,

        /**
         * Show the id on error responses: on the HTML error page, and as
         * requestId in the JSON error body.
         */
        errorResponses: true,

        /**
         * Whether LOG RECORDS carry the id is the logger's own setting,
         * processors.requestId in config/logging.ts. Keep that on while
         * either setting above is on, or an id a visitor quotes cannot be
         * found in the logs: the boot warns when the two disagree.
         */
    },

    /**
     * Cookie subsystem. OPTIONAL — omit this whole block and secure defaults
     * apply (cookies encrypted, HttpOnly, SameSite=Lax, Secure in production).
     * Encrypted cookies are read back with request.cookie(name); signed
     * (readable + tamper-evident) cookies with request.signedCookie(name).
     */
    cookies: {
        /**
         * Encrypt every cookie by default. Names in `except` always stay plaintext
         * and win over a per-cookie mode: an explicit .encrypted() / .signed() on an
         * excepted name is ignored (written plain + a warning). Elsewhere the per-
         * cookie .encrypted() / .signed() / .plain() selects the mode. With
         * `encrypt: false` every cookie is written plain, those included.
         */
        encrypt: true,

        /**
         * Cookie names that are never encrypted. A cookie named here is
         * written as plain text, and request.cookie(name) returns its value
         * as it arrived. Name a cookie here when something other than this
         * app's server writes it and the server reads it: a visitor's
         * consent choice that a script in the page keeps in document.cookie,
         * say. Every other cookie the server reads must be one it encrypted
         * or signed itself.
         */
        except: [],

        /**
         * Secure-by-default attributes for any cookie that doesn't set them
         * explicitly. Per-cookie builder calls (e.g. .sameSite('Strict')) win.
         */
        defaults: {
            httpOnly: true,      // keep cookies off document.cookie
            secure: 'auto',      // Secure only in production (from APP_ENV)
            sameSite: 'Lax',     // 'Lax' | 'Strict' | 'None' (None requires Secure)
            path: '/',
            partitioned: false,  // CHIPS — partition by top-level site (requires Secure)
        },

        /**
         * Per-cookie byte budget (name + value + attributes). Encryption
         * inflates payloads, so a value fine in plaintext can blow this once
         * encrypted. 'throw' (default) fails loud; 'warn' logs and sends anyway.
         */
        maxBytes: 4096,
        onOversize: 'throw',
    },

    /**
     * Bracket-notation input expansion — form bodies and query strings expand keys like
     * user[name] / tags[] into nested objects / arrays (read via request.body.get('user') /
     * request.query.get('filter')). OPTIONAL: omit the block (or a key) and these secure defaults
     * apply. Expansion is always on; these limits only bound it. A request that breaches a limit is
     * rejected with 400; a non-positive / non-integer value fails the boot.
     */
    bracketExpansion: {
        // Max nesting depth per key (a[b][c] = 3) — guards against deeply-nested payloads. Default 16.
        maxDepth: 16,

        /**
         * Max number of input fields (entries) parsed — bounds payload breadth and total array
         * elements. Default 1000.
         */
        maxFields: 1000,
    },

    /**
     * Limits on the shape of a JSON request body, checked as soon as it is parsed, before
     * any input transform or handler reads it. A body under maxBodySize can still nest deeply
     * or hold millions of values, and reading every one of them holds up the server. A body
     * past either limit is refused with 400. OPTIONAL: omit the block (or a key) and these
     * defaults apply; a value that is not a positive whole number fails the boot.
     */
    jsonBody: {
        // The most arrays and objects nested one inside another ([[1]] is 2). Default 64.
        maxDepth: 64,

        /**
         * The most values in a body, every array, object, string, number, boolean and null
         * counted. Raise it for a route that takes large batches in one request. Default 100000.
         */
        maxValues: 100_000,
    },

    // Response streaming (response.stream() / response.eventStream()).
    streaming: {
        /**
         * Interval between SSE heartbeat comment frames in milliseconds. Heartbeats
         * keep proxy idle timeouts from killing quiet event streams AND detect dead
         * connections (a failed heartbeat write aborts request.signal). Keep it
         * below your proxy's read timeout (Nginx default: 60s). 0 disables; a
         * negative / non-integer value fails the boot. Per-route override:
         * eventStream(cb, { heartbeatIntervalMs }). Default 15000.
         */
        heartbeatIntervalMs: env<number>('HTTP_SSE_HEARTBEAT_MS', 15000),
    },

    /**
     * Default security response headers, stamped set-if-absent on EVERY response
     * (success, error pages, 404s, HEAD, streamed responses). OPTIONAL — omit this
     * whole block and the framework's secure defaults apply, EXCEPT the content
     * security policy below, which this app turns on (the framework's default is
     * off, so deleting the block would drop it from every response). It is
     * spelled out here so each option is discoverable. Set a key to false (or
     * null) to disable that header, opt a route out entirely with
     * .withoutSecurityHeaders(), and a header your own code sets always wins
     * over the stamp. A malformed value fails the boot.
     */
    securityHeaders: {
        /**
         * Browsers must trust the declared Content-Type and never sniff a
         * response into a different type ('nosniff' is the header's only value).
         */
        contentTypeOptions: 'nosniff',

        /**
         * Who may embed your pages in a frame — the clickjacking defence.
         * 'SAMEORIGIN' allows your own origin; 'DENY' blocks all framing.
         */
        frameOptions: 'SAMEORIGIN',

        /**
         * How much of the URL leaks in the Referer header: full URLs same-origin,
         * origin only cross-origin, nothing on HTTPS→HTTP downgrades.
         */
        referrerPolicy: 'strict-origin-when-cross-origin',

        /**
         * Keeps the legacy browser XSS auditor explicitly disabled ('0' is the
         * only accepted value or false to remove the header).
         */
        xssProtection: '0',

        /**
         * HSTS — OFF by default, and deliberately so: it pins every visitor's
         * browser to HTTPS-only for maxAgeSeconds, a promise about YOUR
         * deployment the framework will not make for you. Enable it once HTTPS
         * is genuinely in place by replacing false with an options object —
         * {} takes the standard policy (one year, includeSubDomains):
         *
         *     hsts: { maxAgeSeconds: 31536000, includeSubDomains: true, preload: false },
         *
         * Two things to understand BEFORE enabling. includeSubDomains reaches
         * EVERY *.your-domain — including sibling services you may not own; a
         * legacy HTTP subdomain goes dark for every visitor who has hit this
         * app, and the only rollback is serving max-age=0 and waiting for
         * revisits. Set it false when subdomains are not uniformly HTTPS. And
         * behind a TLS-terminating proxy (nginx), also set TRUSTED_PROXIES so
         * X-Forwarded-Proto is honoured, or the header never fires (the boot
         * warns about that exact misconfiguration). preload stays opt-in even
         * then: preload-list inclusion is effectively irreversible.
         */
        hsts: false,

        /**
         * A starter content security policy, the browser's second line of
         * defence if a script ever reaches a page some other way than your own
         * views. Everything loads from the app's own address, and a <script>
         * or <style> runs only when its tag carries the response's nonce:
         * each response gets a fresh one in place of {csp-nonce}, and the
         * <script>, <style> and stylesheet <link> tags a view writes carry
         * the same one, as do the tags assets() writes for the front end. A
         * page built by hand writes it itself, from context.cspNonce. A style
         * attribute in HTML is never allowed, since a nonce belongs to a tag;
         * Vue's style bindings are not attributes and still work.
         *
         * https://rsms.me is allowed for the welcome page's typeface: take it
         * out of style-src and font-src when you replace that page. Add any
         * other site your pages load from to the directive for what they load
         * (img-src for images, connect-src for requests) as you need it.
         *
         * Under `bun run dev` the framework adds the Vite development
         * server's address to the policy, in development only. To trial a
         * change against real traffic before enforcing it, add
         * reportOnly: true beside the policy.
         */
        contentSecurityPolicy: {
            policy: "default-src 'self'; "
                + "script-src 'self' 'nonce-{csp-nonce}'; "
                + "style-src 'self' 'nonce-{csp-nonce}' https://rsms.me; "
                + "font-src 'self' https://rsms.me; "
                + "img-src 'self' data:; "
                + "object-src 'none'; "
                + "base-uri 'self'; "
                + "form-action 'self'",
        },

        // Off until you write a policy, e.g. 'camera=(), microphone=()'.
        permissionsPolicy: false,
    },
};
