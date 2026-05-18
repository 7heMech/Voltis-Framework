import { Instant } from "@voltis/modules/DateTime/Instant";
import type { InvalidHttpDateError } from "@voltis/modules/DateTime/Errors/InvalidHttpDateError";
import { HttpMethod, isHttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpRequestBody } from "@voltis/modules/Http/HttpRequestBody";
import { ContentTypeHeader } from "@voltis/modules/Http/Headers/ContentTypeHeader";
import { MalformedBodyException } from "@voltis/modules/Http/Exceptions/MalformedBodyException";
import { Result } from "@voltis/modules/Utilities/Result";
import {
    extractRequestPathDetails,
    hasTrailingSlash,
    normaliseRoutePath,
} from "@voltis/modules/Http/Routing/RoutePath";
import { emptyRouteParameters } from "@voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import type { RouteParamValues } from "@voltis/modules/Http/Routing/Types/RoutePathParams";
import type { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import type { InferRequest } from "@voltis/modules/Validation/Types/InferSchema";

type MatchedRoute<RouteParams extends object> = {
    method: HttpMethod;
    path: string;
    params: RouteParams;
};

export class HttpRequest<RouteParams extends object = RouteParamValues>
{
    private readonly requestMethod: HttpMethod;
    private readonly requestUrlString: string;
    private readonly requestPath: string;
    private readonly requestQueryString: string;
    private readonly normalisedRequestPath: string;
    private readonly requestHeaders: Headers;
    private readonly bodyInstance: HttpRequestBody;
    private readonly remoteIpAddress: string | null;
    private parsedRequestUrl: URL | null;
    private matchedRoute: MatchedRoute<RouteParamValues> | null;

    private constructor(
        method: HttpMethod,
        requestUrlString: string,
        path: string,
        queryString: string,
        headers: Headers,
        body: HttpRequestBody,
        remoteIp: string | null
    )
    {
        this.requestMethod = method;
        this.requestUrlString = requestUrlString;
        this.requestPath = path;
        this.requestQueryString = queryString;
        this.normalisedRequestPath = normaliseRoutePath(path);
        this.requestHeaders = headers;
        this.bodyInstance = body;
        this.remoteIpAddress = remoteIp;
        this.parsedRequestUrl = null;
        this.matchedRoute = null;
    }

    /**
     * Create a Voltis HTTP request from a Bun Request.
     *
     * Pass `remoteIp` when the socket address is known at the server level
     * (via `server.requestIP(request).address`). It is intentionally separate
     * from the `Request` object because Bun only exposes it on the `Server`
     * instance, not on the request itself. Omit or pass `null` in tests and
     * contexts where the socket address is unavailable.
     */
    public static fromBunRequest(bunRequest: Request, remoteIp: string | null = null): HttpRequest
    {
        const method = bunRequest.method.toUpperCase();

        if (!isHttpMethod(method))
        {
            throw new Error(`Unsupported HTTP method: ${method}`);
        }

        const requestPathDetails = extractRequestPathDetails(bunRequest.url);
        const headers = bunRequest.headers;
        const body = new HttpRequestBody(bunRequest);

        return new HttpRequest(
            method,
            bunRequest.url,
            requestPathDetails.pathname,
            requestPathDetails.queryString,
            headers,
            body,
            remoteIp
        );
    }

    /**
     * Get the HTTP method
     */
    public get method(): HttpMethod
    {
        return this.requestMethod;
    }

    /**
     * Get the full URL object
     */
    public get url(): URL
    {
        return this.ensureParsedRequestUrl();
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
     * Get the query parameters
     */
    public get query(): URLSearchParams
    {
        return this.ensureParsedRequestUrl().searchParams;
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
     * Get the remote socket IP address for this request, or `null` when
     * unavailable (e.g. in tests or behind a reverse proxy that does not
     * forward the original address).
     *
     * This is the raw socket address as seen by the server. When the app
     * runs behind a load balancer or reverse proxy, this will be the proxy's
     * IP rather than the real client IP. Trusted-proxy / X-Forwarded-For
     * support is deferred to a future release.
     */
    public get ip(): string | null
    {
        return this.remoteIpAddress;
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
     * Get the request body as JSON
     */
    public async json<JsonType = unknown>(): Promise<JsonType>
    {
        return await this.bodyInstance.json<JsonType>();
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
     * Check if the request method matches
     */
    public isMethod(method: HttpMethod): boolean
    {
        return this.requestMethod === method;
    }

    /**
     * Check if this is a GET request
     */
    public isGet(): boolean
    {
        return this.requestMethod === HttpMethod.GET;
    }

    /**
     * Check if this is a HEAD request
     */
    public isHead(): boolean
    {
        return this.requestMethod === HttpMethod.HEAD;
    }

    /**
     * Check if this is a POST request
     */
    public isPost(): boolean
    {
        return this.requestMethod === HttpMethod.POST;
    }

    /**
     * Check if this is an OPTIONS request
     */
    public isOptions(): boolean
    {
        return this.requestMethod === HttpMethod.OPTIONS;
    }

    /**
     * Get a query parameter value
     */
    public queryParam(name: string): string | null
    {
        return this.ensureParsedRequestUrl().searchParams.get(name);
    }

    /**
     * Get all values for a query parameter
     */
    public queryParamAll(name: string): string[]
    {
        return this.ensureParsedRequestUrl().searchParams.getAll(name);
    }

    /**
     * Get a single resolved route parameter value.
     */
    public param(name: string): string | null
    {
        return (this.params as RouteParamValues)[name] ?? null;
    }

    /**
     * Validate this request against a {@link RequestValidation} subclass.
     *
     * Instantiates the request class, runs `prepare()` over the parsed
     * body, runs the schema, and either returns the inferred validated
     * payload or throws `ValidationException` (which the framework's
     * exception handler chain renders as a 422).
     *
     * If the request carries a body, the body must be JSON. A
     * non-JSON `Content-Type` (e.g. `multipart/form-data`,
     * `application/x-www-form-urlencoded`) and a structurally
     * malformed JSON document both produce `MalformedBodyException`
     * (HTTP 400) — the body never reaches the schema in that state, so
     * surfacing a validation-style 422 would be misleading. A missing
     * Content-Type is permitted and treated as JSON to keep simple
     * clients (and a great many `curl` invocations) working.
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
        const rawBody = this.hasBody ? await this.parseJsonBody() : {};
        return requestInstance.validateAgainst(rawBody);
    }

    /**
     * Parse the request body as JSON, translating any structural
     * failure into a {@link MalformedBodyException} so the framework's
     * exception pipeline renders a clean 400 response instead of an
     * unhandled `SyntaxError` escaping to the default 500 path.
     *
     * The Content-Type pre-check is the cheap door: if the client
     * declared a non-JSON media type (`multipart/form-data`,
     * `application/x-www-form-urlencoded`, `text/plain`, ...) we fail
     * loud with an actionable message rather than letting `JSON.parse`
     * choke on the first byte. JSON-suffixed media types
     * (`application/vnd.api+json`, `application/ld+json`, etc.) are
     * accepted per RFC 6839.
     */
    private async parseJsonBody(): Promise<unknown>
    {
        const rawContentType = this.header("Content-Type");

        if (rawContentType !== null && rawContentType.length > 0)
        {
            const contentType = ContentTypeHeader.parse(rawContentType);
            const mediaType = contentType.mediaType;
            const isJsonMediaType = mediaType === "application/json" || mediaType.endsWith("+json");

            if (!isJsonMediaType)
            {
                throw new MalformedBodyException(
                    `Expected request body to be JSON, but Content-Type was "${mediaType}".`
                );
            }
        }

        try
        {
            return await this.json<unknown>();
        }
        catch (error)
        {
            throw new MalformedBodyException(
                "The request body is not valid JSON.",
                { cause: error }
            );
        }
    }

    /**
     * Store the matched route metadata for this request lifecycle.
     */
    public setMatchedRoute(
        method: HttpMethod,
        path: string,
        params: RouteParamValues
    ): void
    {
        this.matchedRoute = {
            method: method,
            path: path,
            params: params,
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
}
