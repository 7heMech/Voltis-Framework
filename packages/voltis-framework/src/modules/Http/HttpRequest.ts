import { Instant } from "#voltis/modules/DateTime/Instant";
import type { InvalidHttpDateError } from "#voltis/modules/DateTime/Errors/InvalidHttpDateError";
import { HttpMethod, isHttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { HttpScheme } from "#voltis/modules/Http/Enums/HttpScheme";
import { MediaType } from "#voltis/modules/Http/Enums/MediaType";
import { RequestUrl } from "#voltis/modules/Http/RequestUrl";
import { CookieHeaderParser } from "#voltis/modules/Http/Cookies/CookieHeaderParser";
import type { CookieResolver } from "#voltis/modules/Http/Cookies/CookieResolver";
import { PlainCookieResolver } from "#voltis/modules/Http/Cookies/PlainCookieResolver";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import type { ResolvedForwarding } from "#voltis/modules/Http/TrustedProxy/ResolvedForwarding";
import { TrustedHostNotConfiguredError } from "#voltis/modules/Http/TrustedProxy/Errors/TrustedHostNotConfiguredError";
import { HttpRequestBody } from "#voltis/modules/Http/HttpRequestBody";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { FormMethodOverride } from "#voltis/modules/Http/FormMethodOverride";
import type { RequestBodyStream } from "#voltis/modules/Http/Streaming/RequestBodyStream";
import { AcceptHeader } from "#voltis/modules/Http/Headers/AcceptHeader";
import { ContentTypeHeader } from "#voltis/modules/Http/Headers/ContentTypeHeader";
import { MalformedBodyException } from "#voltis/modules/Http/Exceptions/MalformedBodyException";
import { UnsupportedMediaTypeException } from "#voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
import { BodyInputs } from "#voltis/modules/Http/Inputs/BodyInputs";
import type { InputTransformRunner } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
import { NonCloneableTransformResultError } from "#voltis/modules/Http/Inputs/Transforms/Errors/NonCloneableTransformResultError";
import type { InferAsOutput } from "#voltis/modules/Http/Inputs/InferAsOutput";
import { InputValueCoercer } from "#voltis/modules/Http/Inputs/InputValueCoercer";
import { SchemaGuidedCoercer } from "#voltis/modules/Http/Inputs/SchemaGuidedCoercer";
import { QueryInputs } from "#voltis/modules/Http/Inputs/QueryInputs";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { Result } from "#voltis/modules/Utilities/Result/Result";
import {
    extractRequestPathDetails,
    hasTrailingSlash,
    normaliseRoutePath,
} from "#voltis/modules/Http/Routing/RoutePath";
import { emptyRouteParameters } from "#voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { RouteNamePattern } from "#voltis/modules/Http/Routing/RouteNamePattern";
import { Uri } from "#voltis/modules/Http/Url/Uri";
import type { RouteParamValues } from "#voltis/modules/Http/Routing/Types/RoutePathParams";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import type { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import type { RequestValidation } from "#voltis/modules/Validation/Request/RequestValidation";
import { SchemaValidator } from "#voltis/modules/Validation/SchemaValidator";
import type { InferRequest } from "#voltis/modules/Validation/Types/InferSchema";

type MatchedRoute<RouteParams extends object> = {
    method: HttpMethod;
    path: string;
    params: RouteParams;
    // Resolved full name of the matched route (group prefix + own name), or
    // null for an unnamed route. Powers `request.route?.name` and `routeIs(...)`.
    name: string | null;
};

/**
 * The server-observed connection facts threaded into request
 * construction, plus the trusted-proxy resolver used to interpret them.
 *
 * Every field is optional with a semantically-correct default — the
 * production server (the one `HttpServer` call site) supplies all three,
 * while unit tests building a `Request` directly omit them and get:
 *  - `remoteIp` → `null` (no socket peer)
 *  - `scheme`   → derived from the request URL's protocol
 *  - `trustedProxyResolver` → a disabled resolver (direct-connection
 *    mode: no proxies trusted)
 *  - `allowMethodSpoofing` → off (the method is always the one sent)
 */
export type RequestConnectionOptions = {
    readonly remoteIp?: string | null;
    readonly scheme?: HttpScheme;
    readonly trustedProxyResolver?: ForwardedHeaderResolver;
    /**
     * Resolves inbound cookie values (decrypt / verify) — threaded by the
     * server from the framework's `CookieManager`, exactly like
     * {@link trustedProxyResolver}. Defaults to the no-crypto
     * {@link PlainCookieResolver} when omitted (direct construction in tests).
     */
    readonly cookieResolver?: CookieResolver;
    /**
     * Expands bracket-notation form / query keys (`user[name]`, `tags[]`) into nested objects /
     * arrays. Required — input expansion is core request handling, always wired by the server in
     * production and by the test request factories. Never defaulted on the request itself.
     */
    readonly inputExpander: BracketKeyExpander;
    /**
     * The framework-owned per-request abort authority backing `request.signal`
     * — threaded by the server (wired to the native signal and to stream
     * teardown), exactly like {@link cookieResolver}. Defaults to a standalone
     * broker when omitted (direct construction in tests): fully functional,
     * just with no native disconnect source.
     */
    readonly abortBroker?: RequestAbortBroker;
    /**
     * Whether a `POST` may name another method in its `_method` query
     * parameter, as an HTML form does to reach a `PUT`, `PATCH` or `DELETE`
     * route: the `http.allowMethodSpoofing` setting, threaded by the
     * server. Off when omitted.
     */
    readonly allowMethodSpoofing?: boolean;
    /**
     * The id the server gave this request, read as `request.id`: made by
     * the server for each request it accepts, unless
     * `http.requestId.enabled` is off. `null` when omitted (direct construction in tests).
     */
    readonly requestId?: string | null;
    /**
     * Holds a JSON body to the `http.jsonBody` limits, threaded by the
     * server from the configured guard. The default limits when omitted
     * (direct construction in tests), so a request is never without them.
     */
    readonly jsonBodyShapeGuard?: JsonBodyShapeGuard;
};

export class HttpRequest<RouteParams extends object = RouteParamValues>
{
    // The method the client sent, which `method` is too unless a form
    // named another.
    private readonly requestSentMethod: HttpMethod;
    private readonly allowsMethodOverride: boolean;
    // Null until `method` is first read, which works it out once.
    private resolvedMethod: HttpMethod | null;
    private readonly requestUrlString: string;
    private readonly requestPath: string;
    private readonly requestQueryString: string;
    private readonly normalisedRequestPath: string;
    private readonly requestHeaders: Headers;
    private readonly bodyInstance: HttpRequestBody;
    private readonly remoteIpAddress: string | null;
    private readonly serverScheme: HttpScheme;
    private readonly trustedProxyResolver: ForwardedHeaderResolver;
    private parsedRequestUrl: URL | null;
    private matchedRoute: MatchedRoute<RouteParamValues> | null;
    private queryInputsInstance: QueryInputs | null;
    private bodyInputsInstance: BodyInputs | null;
    private readonly inputExpander: BracketKeyExpander;
    private acceptHeaderInstance: AcceptHeader | null;
    private resolvedForwarding: ResolvedForwarding | null;
    private requestUrlInstance: RequestUrl | null;
    private readonly cookieResolver: CookieResolver;
    private parsedCookies: ReadonlyMap<string, string> | null;
    private readonly resolvedCookies: Map<string, string | undefined>;
    private readonly resolvedSignedCookies: Map<string, string | undefined>;
    private readonly abortBroker: RequestAbortBroker;
    private readonly requestIdentifier: string | null;

    private constructor(
        method: HttpMethod,
        requestUrlString: string,
        path: string,
        queryString: string,
        headers: Headers,
        body: HttpRequestBody,
        remoteIp: string | null,
        serverScheme: HttpScheme,
        trustedProxyResolver: ForwardedHeaderResolver,
        cookieResolver: CookieResolver,
        inputExpander: BracketKeyExpander,
        abortBroker: RequestAbortBroker,
        allowsMethodOverride: boolean,
        requestIdentifier: string | null
    )
    {
        this.requestSentMethod = method;
        this.allowsMethodOverride = allowsMethodOverride;
        this.resolvedMethod = null;
        this.requestUrlString = requestUrlString;
        this.requestPath = path;
        this.requestQueryString = queryString;
        this.normalisedRequestPath = normaliseRoutePath(path);
        this.requestHeaders = headers;
        this.bodyInstance = body;
        this.remoteIpAddress = remoteIp;
        this.serverScheme = serverScheme;
        this.trustedProxyResolver = trustedProxyResolver;
        this.parsedRequestUrl = null;
        this.matchedRoute = null;
        this.queryInputsInstance = null;
        this.bodyInputsInstance = null;
        this.inputExpander = inputExpander;
        this.acceptHeaderInstance = null;
        this.resolvedForwarding = null;
        this.requestUrlInstance = null;
        this.cookieResolver = cookieResolver;
        this.parsedCookies = null;
        this.resolvedCookies = new Map<string, string | undefined>();
        this.resolvedSignedCookies = new Map<string, string | undefined>();
        this.abortBroker = abortBroker;
        this.requestIdentifier = requestIdentifier;
    }

    /**
     * Create a Voltis HTTP request from a Bun Request.
     *
     * The `options` carry the server-observed connection facts, the trusted-proxy
     * resolver, and the input expander (see {@link RequestConnectionOptions}).
     * `options` is required because it carries the mandatory `inputExpander`,
     * which is never defaulted — supplied by the server on real traffic and by the
     * test request factories in tests. The other connection facts within it are
     * optional and default to their correct values: `remoteIp` is `null`, the
     * scheme is derived from the request URL's protocol, the resolver is a disabled
     * (direct-connection) one, and cookies use the plaintext resolver.
     */
    public static fromBunRequest(
        bunRequest: Request,
        options: RequestConnectionOptions
    ): HttpRequest
    {
        const method = bunRequest.method.toUpperCase();

        if (!isHttpMethod(method))
        {
            throw new Error(`Unsupported HTTP method: ${method}`);
        }

        const requestPathDetails = extractRequestPathDetails(bunRequest.url);
        const headers = bunRequest.headers;
        const body = new HttpRequestBody(bunRequest, options.jsonBodyShapeGuard ?? JsonBodyShapeGuard.standard());
        const serverScheme = options.scheme ?? HttpRequest.deriveSchemeFromUrl(bunRequest.url);
        const trustedProxyResolver = options.trustedProxyResolver ?? ForwardedHeaderResolver.disabled();
        const cookieResolver = options.cookieResolver ?? PlainCookieResolver.instance();
        const inputExpander = options.inputExpander;
        const abortBroker = options.abortBroker ?? RequestAbortBroker.standalone();

        return new HttpRequest(
            method,
            bunRequest.url,
            requestPathDetails.pathname,
            requestPathDetails.queryString,
            headers,
            body,
            options.remoteIp ?? null,
            serverScheme,
            trustedProxyResolver,
            cookieResolver,
            inputExpander,
            abortBroker,
            options.allowMethodSpoofing ?? FormMethodOverride.ALLOWED_BY_DEFAULT,
            options.requestId ?? null
        );
    }

    private static deriveSchemeFromUrl(urlString: string): HttpScheme
    {
        return urlString.toLowerCase().startsWith("https:") ? HttpScheme.Https : HttpScheme.Http;
    }

    /**
     * This request's id: a random UUID the server gave it, the same for
     * the whole request. The response carries it as the `X-Request-Id`
     * header, every record logged while the request is handled carries it
     * as `requestId`, and an HTML error page is given it, so a response a
     * visitor reports can be matched to its log records.
     *
     * The same value is `context.requestId`. `null` when
     * `http.requestId.enabled` is off, and on a request built by hand
     * with no id.
     */
    public get id(): string | null
    {
        return this.requestIdentifier;
    }

    /**
     * The request's method: the one the client sent, with one exception.
     * When `http.allowMethodSpoofing` is on, a `POST` whose query string
     * names `PUT`, `PATCH` or `DELETE` in `_method`, as an HTML form does
     * to reach a route a form cannot send, reads as that method here, in
     * every `is…()` check below and in routing. {@link sentMethod} is the
     * method that was sent.
     */
    public get method(): HttpMethod
    {
        if (this.resolvedMethod === null)
        {
            this.resolvedMethod = this.methodIfSentAs(this.requestSentMethod);
        }

        return this.resolvedMethod;
    }

    /**
     * The method the client sent. It is `method` on every request but a
     * form's `POST` that named another method, where `method` is the one
     * the request is handled as and this is still `POST`.
     *
     * Read it for what the client will do next, which depends on what it
     * sent: whether a browser repeats the request after a redirect, and
     * what a log of what arrived should say. Decide what the request may
     * do from `method`.
     */
    public get sentMethod(): HttpMethod
    {
        return this.requestSentMethod;
    }

    /**
     * The method a request to this URL is handled as when it is sent as
     * `sentMethod`: that method, or the one a form's override names, on
     * the same rules as {@link method}. Framework wiring for a CORS
     * preflight, which announces the method of a request still to come,
     * to this request's own URL.
     */
    public methodIfSentAs(sentMethod: HttpMethod): HttpMethod
    {
        return this.allowsMethodOverride
            ? FormMethodOverride.resolve(sentMethod, this.requestQueryString)
            : sentMethod;
    }

    /**
     * Get the request URL — a feature-rich, proxy-aware {@link RequestUrl}
     * wrapper (the primary URL interface). Exposes `host` / `scheme` /
     * `isSecure()` / `segments()` / `is(...)` / `full()` and more, all
     * proxy-aware. The native `URL` remains reachable via
     * `request.url.native` (and `request.url.searchParams`, etc.).
     */
    public get url(): RequestUrl
    {
        if (this.requestUrlInstance === null)
        {
            this.requestUrlInstance = new RequestUrl(
                this.ensureParsedRequestUrl(),
                this.ensureResolvedForwarding()
            );
        }

        return this.requestUrlInstance;
    }

    /**
     * Get the URL pathname
     */
    public get path(): string
    {
        return this.requestPath;
    }

    /**
     * Get the normalised URL pathname used for routing lookups.
     */
    public get normalisedPath(): string
    {
        return this.normalisedRequestPath;
    }

    /**
     * Get the typed query input accessor.
     *
     * Returns a {@link QueryInputs} wrapping the parsed URL's
     * `URLSearchParams`. Provides flat lookups (`get`, `getAll`,
     * `has`, `filled`), bulk projections (`only`, `except`, `all`),
     * and typed coercion against any `v.*` validator (`as`, `tryAs`).
     *
     * Raw `URLSearchParams` remains reachable via
     * `request.url.searchParams` — `QueryInputs` is a convenience
     * layer, not a wall.
     */
    public get query(): QueryInputs
    {
        if (this.queryInputsInstance === null)
        {
            this.queryInputsInstance = new QueryInputs(this.ensureParsedRequestUrl().searchParams, this.inputExpander);
        }

        return this.queryInputsInstance;
    }

    /**
     * Get the typed body input accessor.
     *
     * Returns a {@link BodyInputs} that lazily parses the request body
     * on first access and caches the parsed view. Handles JSON,
     * `application/x-www-form-urlencoded`, and `multipart/form-data`
     * uniformly — see {@link BodyInputs} for the detection rules and
     * the empty-view fallbacks for non-object JSON or unsupported
     * content types.
     *
     * The whole-body parsers on this class (`json()`, `text()`,
     * `formData()`, `bytes()`, `arrayBuffer()`, `rawBody()`) remain
     * available — both surfaces share the same underlying
     * `HttpRequestBody` cache, so calling either does not double-read
     * the body stream.
     */
    public get body(): BodyInputs
    {
        if (this.bodyInputsInstance === null)
        {
            this.bodyInputsInstance = new BodyInputs(this.bodyInstance, this.requestHeaders.get("Content-Type"), this.inputExpander);
        }

        return this.bodyInputsInstance;
    }

    /**
     * Get the request headers
     */
    public get headers(): Headers
    {
        return this.requestHeaders;
    }

    /**
     * Get the matched route metadata for this request.
     */
    public get route(): MatchedRoute<RouteParams> | null
    {
        return this.matchedRoute as MatchedRoute<RouteParams> | null;
    }

    /**
     * Get the resolved route parameters for this request.
     */
    public get params(): RouteParams
    {
        return (this.matchedRoute?.params ?? emptyRouteParameters) as RouteParams;
    }

    /**
     * Whether the matched route's name matches ANY of the given patterns,
     * where `*` is a wildcard (e.g. `request.routeIs("users.*")`). Always
     * `false` for an unnamed route or before a route has matched. See
     * {@link RouteNamePattern} for the matching semantics.
     */
    public routeIs(...patterns: string[]): boolean
    {
        const routeName = this.matchedRoute?.name ?? null;

        if (routeName === null)
        {
            return false;
        }

        return patterns.some((pattern) => RouteNamePattern.matches(pattern, routeName));
    }

    /**
     * The current request's effective URL as a fluent {@link Uri} — a convenient
     * starting point for deriving a related link (e.g. the same URL with an extra
     * query parameter). Built from the proxy-aware public URL ({@link RequestUrl.full}).
     */
    public uri(): Uri
    {
        return Uri.of(this.url.full());
    }

    /**
     * Get the raw query string including the leading question mark.
     */
    public get queryString(): string
    {
        return this.requestQueryString;
    }

    /**
     * Get the raw path including the query string.
     */
    public get pathWithQueryString(): string
    {
        return `${this.requestPath}${this.requestQueryString}`;
    }

    /**
     * Get the normalised path including the original query string.
     */
    public get normalisedPathWithQueryString(): string
    {
        return `${this.normalisedRequestPath}${this.requestQueryString}`;
    }

    /**
     * Determine whether this request should be redirected to its canonical path.
     */
    public get shouldRedirectTrailingSlash(): boolean
    {
        return hasTrailingSlash(this.requestPath);
    }

    /**
     * Check whether the request includes a body.
     */
    public get hasBody(): boolean
    {
        return this.bodyInstance.hasBody;
    }

    /**
     * The raw socket IP address as seen by the server, or `null` when
     * unavailable (e.g. in tests). This is NOT proxy-aware: behind a load
     * balancer or reverse proxy it is the proxy's IP. Use {@link clientIp}
     * for the resolved originating client.
     */
    public get rawIp(): string | null
    {
        return this.remoteIpAddress;
    }

    /**
     * The resolved originating client IP — proxy-aware. When the request
     * arrived through a trusted proxy (per `config('http').trustedProxies`)
     * this is the real client extracted from `X-Forwarded-For`; otherwise
     * it equals {@link rawIp}. `null` only when the socket peer was
     * unavailable.
     */
    public clientIp(): string | null
    {
        return this.ensureResolvedForwarding().clientIp;
    }

    /**
     * The resolved client chain, CLIENT-FIRST: index 0 is {@link clientIp},
     * followed by any further-left, less-trustworthy, client-asserted hops
     * from `X-Forwarded-For`. Equals `[rawIp]` with no trusted proxies.
     */
    public clientIps(): readonly string[]
    {
        return this.ensureResolvedForwarding().clientIps;
    }

    /**
     * The effective request scheme — `"http"` or `"https"`. Proxy-aware
     * (honours a trusted `X-Forwarded-Proto`); otherwise the server's own
     * scheme. A convenience for `request.url.scheme`.
     */
    public scheme(): HttpScheme
    {
        return this.ensureResolvedForwarding().scheme;
    }

    /**
     * Whether the effective scheme is HTTPS. A convenience for
     * `request.url.isSecure()`.
     */
    public secure(): boolean
    {
        return this.ensureResolvedForwarding().isSecure;
    }

    /**
     * The effective host without a port — proxy-aware (honours a trusted
     * `X-Forwarded-Host`). Delegates to {@link RequestUrl.host}, so it
     * carries the same non-null contract: when no host is resolved it
     * falls back to the parsed URL's hostname rather than returning
     * `null`. A caller switching between `request.host()` and
     * `request.url.host` always gets the identical value and type.
     *
     * When a `config('http').trustedHosts` allowlist is configured, the
     * value has been allowlist-validated by the kernel's trusted-host
     * firewall (a bad host is rejected with 400 before any handler runs).
     * With NO allowlist configured it is merely proxy/client-asserted — do
     * not build security-sensitive absolute URLs from it; reach for
     * {@link trustedHost} when you need a guaranteed-validated host.
     */
    public host(): string
    {
        return this.url.host;
    }

    /**
     * The effective port — proxy-aware (honours a trusted
     * `X-Forwarded-Port` / `-Proto`). Delegates to {@link RequestUrl.port},
     * so it carries the same non-null contract: when no port is resolved
     * it falls back to the parsed URL's port (then the scheme default)
     * rather than returning `null`. A convenience for `request.url.port`.
     */
    public port(): number
    {
        return this.url.port;
    }

    /**
     * The external base path from a trusted `X-Forwarded-Prefix`, or `''`.
     * A convenience for `request.url.basePath`. Affects generated URLs
     * only — never routing or `request.path`.
     */
    public basePath(): string
    {
        return this.url.basePath;
    }

    /**
     * The effective host, GUARANTEED to be allowlist-validated. Returns
     * the host when a `config('http').trustedHosts` allowlist is
     * configured (the firewall has already rejected any non-matching host
     * with 400), and throws {@link TrustedHostNotConfiguredError} when no
     * allowlist is configured — there is then no validation to rely on.
     *
     * Use this for security-sensitive absolute URLs (password-reset links,
     * redirects) so a missing allowlist fails loud rather than silently
     * trusting a client-controllable host. {@link tryTrustedHost} is the
     * `Result` counterpart for callers that prefer to branch.
     */
    public trustedHost(): string
    {
        return this.tryTrustedHost().unwrap();
    }

    /**
     * The `Result` counterpart to {@link trustedHost}: `Result.ok(host)`
     * when a trusted-hosts allowlist is configured (so the host is
     * firewall-validated), or `Result.error(TrustedHostNotConfiguredError)`
     * when it is not — letting a caller fall back to a canonical host from
     * config instead of throwing.
     */
    public tryTrustedHost(): Result<string, TrustedHostNotConfiguredError>
    {
        if (this.trustedProxyResolver.hasTrustedHostAllowlist === false)
        {
            return Result.error(new TrustedHostNotConfiguredError());
        }

        return Result.ok(this.host());
    }

    /**
     * Whether this request presented conflicting forwarded headers (both
     * the RFC 7239 `Forwarded` header and a legacy `X-Forwarded-*` header
     * under RFC 7239 mode). Read by the kernel's forwarded-header firewall
     * to reject the request with 400.
     */
    public hasConflictingForwardedHeaders(): boolean
    {
        return this.ensureResolvedForwarding().hasConflictingForwardedHeaders;
    }

    /**
     * Get a specific header value
     */
    public header(name: string): string | null
    {
        return this.requestHeaders.get(name);
    }

    /**
     * Check if the request has a specific header
     */
    public hasHeader(name: string): boolean
    {
        return this.requestHeaders.has(name);
    }

    /**
     * The framework-owned client-disconnect signal for this request (cf.
     * ASP.NET's `RequestAborted`). Aborts when the client is gone — pass it
     * anywhere an `AbortSignal` is accepted so abandoned requests stop
     * their upstream work:
     *
     *     const upstream = await fetch(url, { signal: context.request.signal });
     *
     * Fidelity depends on the response type: on framework-managed streamed
     * responses (`response.stream()` / `eventStream()`) the signal is
     * first-class — backed by Bun's guaranteed stream cancellation plus
     * heartbeat failure detection. On buffered responses it is best-effort
     * (native runtime signal only). It never fires on normal completion.
     */
    public get signal(): AbortSignal
    {
        return this.abortBroker.signal;
    }

    /**
     * The `Last-Event-ID` request header an `EventSource` sends when
     * reconnecting to an event stream, or `null` on a fresh connection.
     * Pairs with the `id` field on sent events (`stream.send(data, { id })`)
     * to resume a stream from where the client left off.
     */
    public lastEventId(): string | null
    {
        return this.header("Last-Event-ID");
    }

    /**
     * Read a cookie sent by the client, resolved through the default policy:
     * an encrypted cookie is decrypted; a plaintext (excepted) cookie is
     * returned as-is. Returns `undefined` when the cookie is absent OR when a
     * decrypt fails — a tampered or stale-key value is treated as absent, never
     * an error, so a single "no usable value" signal is all a caller handles
     * (and key rotation never logs users out).
     *
     * Async because decryption is async. For a signed (readable + tamper-
     * evident) cookie, use {@link signedCookie}.
     */
    public async cookie(name: string): Promise<string | undefined>
    {
        if (this.resolvedCookies.has(name) === true)
        {
            return this.resolvedCookies.get(name);
        }

        const rawValue = this.rawCookies().get(name);
        const resolved = rawValue === undefined
            ? undefined
            : await this.cookieResolver.resolve(name, rawValue);

        this.resolvedCookies.set(name, resolved);
        return resolved;
    }

    /**
     * Read a signed cookie — its value is plaintext but carries a MAC. Returns
     * the verified value, or `undefined` when the cookie is absent or its
     * signature fails to verify (treated as absent). Pairs with
     * `Cookie.create(name, value).signed()` on the response side.
     */
    public async signedCookie(name: string): Promise<string | undefined>
    {
        if (this.resolvedSignedCookies.has(name) === true)
        {
            return this.resolvedSignedCookies.get(name);
        }

        const rawValue = this.rawCookies().get(name);
        const resolved = rawValue === undefined
            ? undefined
            : await this.cookieResolver.resolveSigned(name, rawValue);

        this.resolvedSignedCookies.set(name, resolved);
        return resolved;
    }

    /**
     * Whether the request sent a cookie with this name. Synchronous — it does
     * not decrypt, so a present-but-undecryptable cookie still reports `true`.
     */
    public hasCookie(name: string): boolean
    {
        return this.rawCookies().has(name);
    }

    /**
     * The names of every cookie the request sent, in header order. Synchronous,
     * no decryption.
     */
    public cookieNames(): readonly string[]
    {
        return [...this.rawCookies().keys()];
    }

    /**
     * How many cookies the request sent. Synchronous, no decryption.
     */
    public cookieCount(): number
    {
        return this.rawCookies().size;
    }

    /**
     * The total inbound cookie size in bytes — the byte length of the raw
     * `Cookie` header value. This is the figure that counts against the
     * browser's ~50-cookie / ~4 KB per-domain budget, so it is the number to
     * watch when deciding whether to trim what is stored client-side.
     */
    public cookieBytes(): number
    {
        return Buffer.byteLength(this.requestHeaders.get("Cookie") ?? "", "utf8");
    }

    private rawCookies(): ReadonlyMap<string, string>
    {
        if (this.parsedCookies === null)
        {
            this.parsedCookies = CookieHeaderParser.parse(this.requestHeaders.get("Cookie"));
        }

        return this.parsedCookies;
    }

    /**
     * Extract the token from an `Authorization: Bearer <token>` header, or
     * `null` when the header is absent or does not carry a `Bearer`
     * credential.
     *
     * The scheme is matched case-insensitively (RFC 7235 §2.1 — `auth-scheme`
     * is case-insensitive) and surrounding / repeated whitespace is tolerated
     * (RFC 7235 `1*SP`). An empty token (`Authorization: Bearer`) yields
     * `null`, never an empty string, so `null` is the single "no usable token"
     * signal a caller has to handle.
     */
    public bearerToken(): string | null
    {
        const authorisationHeader = this.header("Authorization");

        if (authorisationHeader === null)
        {
            return null;
        }

        const trimmedHeader = authorisationHeader.trim();
        const separatorIndex = trimmedHeader.indexOf(" ");

        if (separatorIndex === -1)
        {
            return null;
        }

        const scheme = trimmedHeader.slice(0, separatorIndex);

        if (scheme.toLowerCase() !== "bearer")
        {
            return null;
        }

        // The leading `.trim()` guarantees a non-whitespace final character, so
        // the remainder after the first space is always a non-empty token. A
        // bare `Bearer` with no token has no space and already returned `null`
        // at the separator guard above — so this never yields an empty string.
        return trimmedHeader.slice(separatorIndex + 1).trim();
    }

    /**
     * Reads an HTTP-date header (e.g. `Date`, `Last-Modified`,
     * `If-Modified-Since`, `If-Unmodified-Since`) and returns the
     * parsed {@link Instant}.
     *
     * Three outcomes, encoded in one `Result`:
     *  - `Result.ok(null)`   — the header is absent. Distinguishing
     *    "not sent" from "sent but malformed" matters for cache and
     *    precondition logic (e.g. RFC 7232 `If-Modified-Since`: a
     *    malformed value is treated very differently from no value).
     *  - `Result.ok(instant)` — the header parsed cleanly through all
     *    three RFC 7231 §7.1.1.1 wire formats with strict field
     *    validation.
     *  - `Result.error`      — the header was present but did not
     *    match any accepted format. The error is
     *    {@link InvalidHttpDateError} so middleware can map it to a
     *    400 Bad Request rather than the framework's default 500.
     *
     * If a peer sends the same date header more than once, the Fetch
     * spec has `Headers.get(name)` return the comma-joined combination
     * of every value. That joined string fails the parser's anchored
     * regex (no wire format permits an embedded comma between two
     * full dates), so the call resolves to `Result.error` rather than
     * silently picking one of the values. In practice every Date-
     * bearing header is declared singular by its respective RFC, so
     * the framework never sees the multi-value case on real traffic
     * — the behaviour documented here is the safety floor for a
     * misbehaving peer, not a path the framework expects to hit.
     */
    public tryDateHeader(name: string): Result<Instant | null, InvalidHttpDateError>
    {
        const rawValue = this.requestHeaders.get(name);

        if (rawValue === null)
        {
            return Result.ok(null);
        }

        const parsed = Instant.tryFromHttpDate(rawValue);

        if (parsed.isError())
        {
            return Result.error(parsed.error);
        }

        return Result.ok(parsed.value);
    }

    /**
     * Get the parsed `Accept` header — the content-negotiation engine.
     * Lazily parsed once and cached. This is the escape hatch for advanced
     * negotiation; the predicates below cover the common cases.
     */
    public acceptHeader(): AcceptHeader
    {
        if (this.acceptHeaderInstance === null)
        {
            this.acceptHeaderInstance = AcceptHeader.parse(this.requestHeaders.get("Accept"));
        }

        return this.acceptHeaderInstance;
    }

    /**
     * Whether the client accepts the given media type (honours `*` / `type/*`
     * wildcards and `+json` / `+xml` structured suffixes).
     */
    public accepts(mediaType: string): boolean
    {
        return this.acceptHeader().accepts(mediaType);
    }

    /**
     * Of the media types this endpoint can produce, return the one the client
     * most prefers (in the caller's spelling), or `null` when the client
     * accepts none of them.
     */
    public prefers(offered: readonly string[]): string | null
    {
        return this.acceptHeader().prefers(offered);
    }

    /**
     * Whether the client accepts JSON (`application/json`, any `+json`
     * structured suffix, `application/*`, or `*` / *).
     */
    public acceptsJson(): boolean
    {
        return this.acceptHeader().acceptsJson();
    }

    /**
     * Whether the client accepts HTML (`text/html`, `text/*`, or `*` / *).
     */
    public acceptsHtml(): boolean
    {
        return this.acceptHeader().acceptsHtml();
    }

    /**
     * Whether the client accepts XML (`application/xml`, `text/xml`, any
     * `+xml` structured suffix, the matching `type/*`, or `*` / *).
     */
    public acceptsXml(): boolean
    {
        return this.acceptHeader().acceptsXml();
    }

    /**
     * Whether the request was made by an AJAX client (`X-Requested-With:
     * XMLHttpRequest`, case-insensitive). Used as the tie-breaker in
     * {@link wantsJson} when the `Accept` header expresses no JSON-vs-HTML
     * preference.
     */
    public isXmlHttpRequest(): boolean
    {
        return this.requestHeaders.get("X-Requested-With")?.toLowerCase() === "xmlhttprequest";
    }

    /**
     * The single content-negotiation decision method: should this request be
     * answered with JSON (rather than HTML)?
     *
     *  - `Accept` ranks JSON above HTML → `true`
     *  - `Accept` ranks HTML above JSON → `false`
     *  - the client is indifferent (`*` / * or no `Accept`) → `true` only when
     *    the request is an XHR call, else `false`
     *
     * Use the pure {@link acceptsJson} / {@link acceptsHtml} predicates when
     * you need set-membership rather than a decision.
     */
    public wantsJson(): boolean
    {
        const accept = this.acceptHeader();
        const jsonAcceptable = accept.acceptsJson();
        const htmlAcceptable = accept.acceptsHtml();

        if (jsonAcceptable && htmlAcceptable && !accept.isIndifferent)
        {
            const jsonRank = accept.rankOf(MediaType.Json);
            const htmlRank = accept.rankOf(MediaType.Html);

            if (jsonRank < htmlRank)
            {
                return true;
            }

            if (htmlRank < jsonRank)
            {
                return false;
            }

            return this.isXmlHttpRequest();
        }

        if (jsonAcceptable && !htmlAcceptable)
        {
            return true;
        }

        if (htmlAcceptable && !jsonAcceptable)
        {
            return false;
        }

        return this.isXmlHttpRequest();
    }

    /**
     * Whether this request should be answered with an HTML page: its
     * `Accept` header names `text/html` itself, and {@link wantsJson} is
     * false. A browser loading a page or submitting a form sends such a
     * header.
     *
     * It is not the opposite of {@link wantsJson}. A client that states no
     * preference, with no `Accept` header or with only a wildcard, as a
     * bare `fetch()` and `curl` send, wants neither, so both read false
     * for it. {@link acceptsHtml} is true for that client, since a
     * wildcard covers HTML; this asks whether the client asked for HTML.
     */
    public wantsHtml(): boolean
    {
        return this.acceptHeader().explicitlyAccepts(MediaType.Html) && this.wantsJson() === false;
    }

    /**
     * Whether the request *body* is declared as a JSON-family `Content-Type`
     * — `application/json` or any RFC 6839 `+json` structured suffix
     * (`application/ld+json`, `application/vnd.api+json`). An absent or empty
     * `Content-Type` returns `false`; charset and other parameters are
     * ignored; matching is case-insensitive.
     *
     * Contrast {@link wantsJson} / {@link acceptsJson}, which read the
     * `Accept` header to decide the *response* representation. `isJson()`
     * reports what came in; `wantsJson()` decides what should go out.
     */
    public isJson(): boolean
    {
        const rawContentType = this.header("Content-Type");

        if (rawContentType === null || rawContentType.length === 0)
        {
            return false;
        }

        return ContentTypeHeader.parse(rawContentType).isJson();
    }

    /**
     * Get the request body as JSON. This is the raw whole-body
     * accessor: no Content-Type contract is enforced — calling it is
     * the caller's assertion that the body is JSON (useful for clients
     * that send JSON under `text/plain` and friends), while
     * {@link validate} and {@link body} are the type-aware layers.
     *
     * An empty or unparseable body throws
     * {@link MalformedBodyException} (400) with the underlying parse
     * error preserved on `cause`; a body holding a key that could change
     * an object's prototype throws `UnsafeInputKeyException` (400); an
     * oversized body throws `PayloadTooLargeException` (413) from the
     * body-size cap. Use {@link tryJson} to branch on malformed input
     * inline instead of unwinding.
     */
    public async json<JsonType = unknown>(): Promise<JsonType>
    {
        return await this.bodyInstance.json<JsonType>();
    }

    /**
     * `Result`-returning counterpart to {@link json}. Returns
     * `Result.ok(parsed)` for a parseable body and
     * `Result.error(MalformedBodyException)` when the body is empty or
     * not valid JSON — for handlers that treat malformed input as a
     * normal branch (e.g. falling back to another body format) rather
     * than an unwound 400.
     *
     * Only the malformed-body failure is captured. Anything else —
     * notably the body-size cap's `PayloadTooLargeException` (413), and
     * the refusal of a key that could change an object's prototype
     * (`UnsafeInputKeyException`, 400) — keeps unwinding to the
     * exception pipeline, because a Result branch must never swallow the
     * framework's security limits.
     */
    public async tryJson<JsonType = unknown>(): Promise<Result<JsonType, MalformedBodyException>>
    {
        try
        {
            return Result.ok(await this.json<JsonType>());
        }
        catch (error)
        {
            if (error instanceof MalformedBodyException)
            {
                return Result.error(error);
            }

            throw error;
        }
    }

    /**
     * Get the request body parsed as XML, through the security-hardened
     * parser. The whole-body XML counterpart to {@link json}.
     *
     * Guards the `Content-Type` is XML-family (`application/xml`, `text/xml`,
     * or any `+xml` suffix) — a non-XML type fails here with
     * `UnsupportedMediaTypeException` (415) naming the offending type,
     * before the body is read. A body the hardened parser rejects
     * (malformed, too deeply nested, entity-expansion limit) or an empty
     * body surfaces as `MalformedBodyException` (400) from the body layer,
     * so bad input is a client error rather than an unhandled 500. An
     * oversized body surfaces as `PayloadTooLargeException` (413) from the
     * body-size cap, never as a malformed wrap. A missing `Content-Type`
     * is permitted and treated as XML, mirroring the JSON body contract.
     */
    public async xml<XmlType = unknown>(): Promise<XmlType>
    {
        const rawContentType = this.header("Content-Type");

        if (rawContentType !== null && rawContentType.length > 0)
        {
            const contentType = ContentTypeHeader.parse(rawContentType);

            if (!contentType.isXml())
            {
                throw new UnsupportedMediaTypeException(
                    contentType.mediaType,
                    `Expected request body to be XML, but Content-Type was "${contentType.mediaType}".`
                );
            }
        }

        return await this.bodyInstance.xml<XmlType>();
    }

    /**
     * Get the request body as text
     */
    public async text(): Promise<string>
    {
        return await this.bodyInstance.text();
    }

    /**
     * Get the request body as FormData
     */
    public async formData(): Promise<FormData>
    {
        return await this.bodyInstance.formData();
    }

    /**
     * Get the request body as ArrayBuffer
     */
    public async arrayBuffer(): Promise<ArrayBuffer>
    {
        return await this.bodyInstance.arrayBuffer();
    }

    /**
     * Get the raw request body bytes.
     */
    public async rawBody(): Promise<Uint8Array>
    {
        return await this.bytes();
    }

    /**
     * Get the request body as bytes.
     */
    public async bytes(): Promise<Uint8Array>
    {
        return await this.bodyInstance.bytes();
    }

    /**
     * Open the streamed, chunk-by-chunk reading mode for this request's
     * body — the opt-in alternative to the buffered accessors for large
     * or incremental payloads (uploads, relays, hashing):
     *
     *     let receivedBytes = 0;
     *
     *     for await (const chunk of context.request.bodyStream())
     *     {
     *         receivedBytes += chunk.byteLength;
     *     }
     *
     * A request body arrives over the socket exactly once, so a request
     * is consumed in exactly ONE mode. Calling this after any buffered
     * read (`text()`, `json()`, `xml()`, `bytes()`, `arrayBuffer()`,
     * `formData()`, the `request.body.*` views, or `validate()`) throws
     * `RequestBodyAlreadyBufferedError`; calling any of those — or this
     * method again — after streaming throws
     * `RequestBodyAlreadyStreamedError`. Streamed bodies bypass the input
     * pipeline entirely (no transforms, no frozen views, no validation):
     * the raw bytes reach the consumer as they arrive off the wire.
     *
     * The stream enforces the route's effective body-size cap per chunk
     * (the `.maxBodySize(...)` override or the global `http.maxBodySize`),
     * throwing `PayloadTooLargeException` (413) the moment the running
     * tally exceeds it. A client disconnect mid-upload aborts
     * {@link signal} and rejects the pending read with its reason. A
     * bodiless request (GET/HEAD) yields an empty, already-complete
     * stream — the mode still flips.
     */
    public bodyStream(): RequestBodyStream
    {
        return this.bodyInstance.openStream(this.abortBroker);
    }

    /**
     * Arm the request-body size cap (in bytes) for this request. The
     * kernel calls this once the matched route's effective limit is
     * known — the route's `.maxBodySize(...)` override, or the global
     * `http.maxBodySize` — so every body read (`json()`, `text()`,
     * `validate()`, form data, …) throws `PayloadTooLargeException`
     * for an oversized body before any parsing or validation runs.
     * Framework wiring; handlers never need to call it.
     */
    public applyBodyLimit(maxBodyBytes: number): void
    {
        this.bodyInstance.applyMaxBytes(maxBodyBytes);
    }

    /**
     * Arm the composed input-transform runner for this request. The kernel
     * calls this once, before the handler runs, with the runner it composed
     * from the active transforms. Forwarding the runner to the body instance
     * makes it the single source of truth: the JSON parse path applies it once
     * (covering both `request.json()` and `request.body.*`), and the form-body
     * view reads the same runner from the body instance. Unarmed (the default,
     * e.g. requests constructed directly in tests), no transform runs and the
     * parsed body is exactly what the client sent. Framework wiring; handlers
     * never need to call it.
     */
    public applyInputTransforms(runner: InputTransformRunner): void
    {
        this.bodyInstance.applyInputTransformRunner(runner);
    }

    /**
     * Check if the request method matches
     */
    public isMethod(method: HttpMethod): boolean
    {
        return this.method === method;
    }

    /**
     * Check if this is a GET request
     */
    public isGet(): boolean
    {
        return this.method === HttpMethod.GET;
    }

    /**
     * Check if this is a HEAD request
     */
    public isHead(): boolean
    {
        return this.method === HttpMethod.HEAD;
    }

    /**
     * Check if this is a POST request
     */
    public isPost(): boolean
    {
        return this.method === HttpMethod.POST;
    }

    /**
     * Check if this is an OPTIONS request
     */
    public isOptions(): boolean
    {
        return this.method === HttpMethod.OPTIONS;
    }

    /**
     * Check if this is a PUT request
     */
    public isPut(): boolean
    {
        return this.method === HttpMethod.PUT;
    }

    /**
     * Check if this is a PATCH request
     */
    public isPatch(): boolean
    {
        return this.method === HttpMethod.PATCH;
    }

    /**
     * Check if this is a DELETE request
     */
    public isDelete(): boolean
    {
        return this.method === HttpMethod.DELETE;
    }

    /**
     * Get a single resolved route parameter value.
     */
    public param(name: string): string | null
    {
        return (this.params as RouteParamValues)[name] ?? null;
    }

    /**
     * Validate a single route parameter against a `v.*` field
     * validator and return the typed value, or throw
     * {@link ValidationException} on failure. Route param values
     * arrive on the wire as strings (extracted from the URL path),
     * so coercion behaves the same as `query.as(...)`: numeric and
     * boolean validators get a small string-coercion pre-pass via
     * {@link InputValueCoercer}; every other validator type sees the
     * raw string.
     *
     * Sits alongside the existing `request.params` (typed plain object
     * via path inference, e.g. `request.params.id`) and the existing
     * `request.param(name)` (single raw string lookup) — those are
     * preserved exactly as-is. The asymmetry vs `query.as(...)` /
     * `body.as(...)` is deliberate: wrapping `request.params` in a
     * class to gain a `.as(...)` method would break the typed
     * destructure pattern (`const { id, book } = request.params`),
     * which is a far more common access path.
     */
    public async paramAs<Field extends FieldValidator<unknown, boolean, boolean>>(
        name: string,
        validator: Field
    ): Promise<InferAsOutput<Field>>
    {
        const rawValue = this.param(name);
        const value = rawValue === null
            ? undefined
            : InputValueCoercer.coerceForValidator(rawValue, validator);

        const schema = new SchemaValidator({ [name]: validator });
        const outcome = await schema.validateWithoutThrow({ [name]: value });

        if (outcome.success)
        {
            return (outcome.data as Record<string, unknown>)[name] as InferAsOutput<Field>;
        }

        throw new ValidationException(outcome.errors.all());
    }

    /**
     * `Result`-returning counterpart to {@link paramAs}. Returns
     * `Result.ok(value)` on success (or `Result.ok(null)` when the
     * parameter is absent and the validator permits it), and
     * `Result.error(ValidationException)` on failure. Mirrors the
     * existing `tryDateHeader` convention of collapsing absence and
     * explicit null into `null` for the caller's branching
     * convenience.
     */
    public async tryParamAs<Field extends FieldValidator<unknown, boolean, boolean>>(
        name: string,
        validator: Field
    ): Promise<Result<InferAsOutput<Field> | null, ValidationException>>
    {
        const rawValue = this.param(name);
        const value = rawValue === null
            ? undefined
            : InputValueCoercer.coerceForValidator(rawValue, validator);

        const schema = new SchemaValidator({ [name]: validator });
        const outcome = await schema.validateWithoutThrow({ [name]: value });

        if (outcome.success)
        {
            const resolved = (outcome.data as Record<string, unknown>)[name];
            return Result.ok((resolved ?? null) as InferAsOutput<Field> | null);
        }

        return Result.error(new ValidationException(outcome.errors.all()));
    }

    /**
     * Validate this request against a {@link RequestValidation} subclass.
     *
     * Instantiates the request class, runs `prepare()` over the parsed
     * body, runs the schema, and either returns the inferred validated
     * payload or throws `ValidationException` (which the framework's
     * exception handler chain renders as a 422).
     *
     * If the request carries a body it must be JSON or a form —
     * `application/x-www-form-urlencoded` or `multipart/form-data`. Any
     * other declared `Content-Type` (`text/plain`, `application/xml`, …)
     * produces `UnsupportedMediaTypeException` (HTTP 415) before the
     * body is read; a structurally malformed body under an acceptable
     * type produces `MalformedBodyException` (HTTP 400). The body
     * never reaches the schema in either state, so surfacing a
     * validation-style 422 would be misleading. A missing Content-Type
     * is permitted and treated as JSON to keep simple clients (and a
     * great many `curl` invocations) working.
     *
     * Form bodies validate like JSON bodies: the parsed view is
     * bracket-expanded and input-transformed exactly like every
     * `request.body.*` read, then coerced against the schema — wire
     * strings become numbers / booleans where the schema says so
     * (schema-guided and non-fixing: an unparseable string passes
     * through so the field rejects it with its real error), and
     * multipart `File` parts reach the schema untouched. JSON bodies
     * are never coerced — JSON already carries real types, so a JSON
     * string `"30"` for a number field stays a type error.
     *
     * The return type is fully derived from the schema declared inside
     * `RequestClass.schema()` — no `as` casts at the call site:
     *
     * ```ts
     * const data = await context.request.validate(CreateEventRequest);
     * // data is typed as { title: string; location?: string }
     * ```
     */
    public async validate<RequestType extends RequestValidation>(
        RequestClass: new () => RequestType
    ): Promise<InferRequest<RequestType>>
    {
        // TODO: constructor-injected dependencies on RequestValidation
        // subclasses. Today the instantiation is a zero-arg
        // `new RequestClass()` with no container involvement, so a
        // subclass declaring constructor dependencies (e.g. a JwtDecoder
        // service) would receive `undefined` and crash inside
        // `prepare()`. Resolving via `serviceContainer.resolve(...)`
        // would require threading the container and the request-scoped
        // store into `HttpRequest` — a real feature with its own
        // design discussion, deferred until prioritised. The docs in
        // `docs/validation/form-requests.md` explicitly call this out
        // so userland doesn't assume DI works.
        const requestInstance = new RequestClass();
        return requestInstance.validateAgainst(await this.snapshotBodyForValidation(requestInstance));
    }

    /**
     * Build the private, mutable body snapshot handed to the validation
     * pipeline. `prepare()` is allowed to reshape the body in place, so
     * {@link validate} never hands it the shared deep-frozen view — each
     * body kind produces its own fresh tree:
     *
     * **JSON** (or missing Content-Type): the memoised `json()` parse is
     * `structuredClone`d. The clone is deliberately unconditional — not
     * gated on the request class overriding `prepare()`. Skipping it
     * would tie the "validated data is a fresh object you own" guarantee
     * to two validator internals nothing currently pins (never mutating
     * its input; never aliasing input containers in its output), and
     * would make mutability differ between request classes with and
     * without a `prepare()` override. One clone per `validate()` call —
     * cheaper than the JSON parse that precedes it and bounded by the
     * body-size cap — buys uniform semantics and a hard containment
     * boundary around the shared frozen view. The cloned value is
     * `JSON.parse` output plus whatever the input transforms returned;
     * only a transform violating its return-plain-data contract
     * (returning a function, symbol, promise, or stream) can make the
     * clone throw, and that server-side misconfiguration is rethrown as
     * `NonCloneableTransformResultError` naming the culprit rather than
     * escaping as a bare `DataCloneError` 500.
     *
     * **Form** (urlencoded / multipart): the parsed `body.all()` view —
     * bracket-expanded and input-transformed exactly like every other
     * `request.body.*` read — is rebuilt by {@link SchemaGuidedCoercer}
     * into a fresh mutable tree, coercing the string leaves the schema
     * types as number / boolean (non-fixing: an unparseable string
     * passes through for the validator's real error). The rebuild IS
     * the snapshot, so no `structuredClone` runs on this path and
     * multipart `File` parts keep their original references.
     *
     * Any other declared Content-Type is refused with a 415 by
     * {@link detectValidationBodyKind} before the body is read.
     */
    private async snapshotBodyForValidation(requestInstance: RequestValidation): Promise<unknown>
    {
        // Guarded here as well as in the body reads below: the bodiless
        // early-return would otherwise let validate() quietly validate {}
        // on a request whose body was claimed by bodyStream() — the
        // one-shot contract must fail loud on every buffered surface.
        this.bodyInstance.assertNotStreamed("snapshot the request body for validation");

        if (this.hasBody === false)
        {
            return {};
        }

        if (this.detectValidationBodyKind() === "form")
        {
            const formView = await this.body.all();

            // resolveSchema() memoises on the request instance, so this build
            // is the same SchemaValidator tree validateAgainst() runs next —
            // one build per validate() call, and coercion can never be guided
            // by a different shape than the one that validates.
            return SchemaGuidedCoercer.coerce(formView, requestInstance.resolveSchema());
        }

        const parsedBody = await this.json<unknown>();

        try
        {
            return structuredClone(parsedBody);
        }
        catch (error)
        {
            throw new NonCloneableTransformResultError(error);
        }
    }

    /**
     * Classify the body for the {@link validate} path, enforcing the
     * Content-Type contract up front: JSON-family media types (including
     * `+json` structured suffixes like `application/vnd.api+json`, per
     * RFC 6839) take the JSON path, the two form encodings
     * (`application/x-www-form-urlencoded`, `multipart/form-data`) take
     * the form path, and anything else — `text/plain`,
     * `application/xml`, … — is refused with
     * `UnsupportedMediaTypeException` (415) **before the body is read**,
     * rather than letting a parse choke on the first byte. A missing
     * Content-Type is treated as JSON so simple clients (and a great
     * many `curl` invocations) keep working.
     *
     * The parses behind both paths surface an empty or unparseable body
     * as {@link MalformedBodyException} (400) and an oversized one as
     * `PayloadTooLargeException` (413).
     */
    private detectValidationBodyKind(): "json" | "form"
    {
        const rawContentType = this.header("Content-Type");

        if (rawContentType === null || rawContentType.length === 0)
        {
            return "json";
        }

        const contentType = ContentTypeHeader.parse(rawContentType);

        if (contentType.isJson())
        {
            return "json";
        }

        if (contentType.mediaType === MediaType.Form || contentType.mediaType === MediaType.Multipart)
        {
            return "form";
        }

        throw new UnsupportedMediaTypeException(
            contentType.mediaType,
            "Expected request body to be JSON or form data (application/x-www-form-urlencoded or " +
            `multipart/form-data), but Content-Type was "${contentType.mediaType}".`
        );
    }

    /**
     * Store the matched route metadata for this request lifecycle.
     */
    public setMatchedRoute(
        method: HttpMethod,
        path: string,
        params: RouteParamValues,
        name: string | null
    ): void
    {
        this.matchedRoute = {
            method: method,
            path: path,
            params: params,
            name: name,
        };
    }

    /**
     * Clear the matched route metadata.
     */
    public clearMatchedRoute(): void
    {
        this.matchedRoute = null;
    }

    private ensureParsedRequestUrl(): URL
    {
        if (this.parsedRequestUrl === null)
        {
            this.parsedRequestUrl = new URL(this.requestUrlString);
        }

        return this.parsedRequestUrl;
    }

    /**
     * Resolve the proxy-aware forwarding facts (client IP / scheme / host
     * / port) once per request, lazily and cached. Both `request.url` and
     * the IP / scheme / host / port accessors flow through here, so the
     * `X-Forwarded-*` headers are parsed at most once. Uses the injected
     * resolver — never a global.
     */
    private ensureResolvedForwarding(): ResolvedForwarding
    {
        if (this.resolvedForwarding === null)
        {
            const parsedUrl = this.ensureParsedRequestUrl();

            this.resolvedForwarding = this.trustedProxyResolver.resolve({
                rawPeerIp: this.remoteIpAddress,
                headers: this.requestHeaders,
                localScheme: this.serverScheme,
                localHost: parsedUrl.hostname.length > 0 ? parsedUrl.hostname : null,
                localPort: this.derivePortFromUrl(parsedUrl),
            });
        }

        return this.resolvedForwarding;
    }

    private derivePortFromUrl(parsedUrl: URL): number
    {
        if (parsedUrl.port !== "")
        {
            return Number(parsedUrl.port);
        }

        return this.serverScheme === HttpScheme.Https ? 443 : 80;
    }
}
