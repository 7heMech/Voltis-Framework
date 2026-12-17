import type { Instant } from "#voltis/modules/DateTime/Instant";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ConditionalRequestEvaluator } from "#voltis/modules/Http/Conditional/ConditionalRequestEvaluator";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MediaType } from "#voltis/modules/Http/Enums/MediaType";
import { CacheControl } from "#voltis/modules/Http/Headers/CacheControl";
import { EntityTag } from "#voltis/modules/Http/Headers/EntityTag";
import { VaryHeader } from "#voltis/modules/Http/Headers/VaryHeader";
import { XmlSerialiser } from "#voltis/modules/Http/Xml/XmlSerialiser";
import { Cookie } from "#voltis/modules/Http/Cookies/Cookie";
import { CookieJar } from "#voltis/modules/Http/Cookies/CookieJar";
import { CookiePrefix } from "#voltis/modules/Http/Cookies/CookiePrefix";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { StreamedResponseBody } from "#voltis/modules/Http/Streaming/StreamedResponseBody";
import type { StreamCallback, EventStreamCallback } from "#voltis/modules/Http/Streaming/StreamedResponseBody";
import { DEFAULT_HEARTBEAT_INTERVAL_MS } from "#voltis/modules/Http/Streaming/Config/StreamingConfig";
import type { ResolvedStreamingConfig } from "#voltis/modules/Http/Streaming/Config/StreamingConfig";
import { InvalidHeartbeatIntervalError } from "#voltis/modules/Http/Streaming/Errors/InvalidHeartbeatIntervalError";
import type { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import { JsonCycleLocator } from "#voltis/modules/Http/Json/JsonCycleLocator";
import type { EmptyJsonValueKind } from "#voltis/modules/Http/Json/Types/EmptyJsonValueKind";
import type { JsonCycle } from "#voltis/modules/Http/Json/Types/JsonCycle";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { EmptyJsonResponseError } from "#voltis/modules/Http/Errors/EmptyJsonResponseError";
import { ResponseCycleError } from "#voltis/modules/Http/Errors/ResponseCycleError";
import { ViewRenderingUnavailableError } from "#voltis/modules/Http/View/Errors/ViewRenderingUnavailableError";
import type { RequestViewRendering } from "#voltis/modules/Http/View/RequestViewRendering";
import type { ViewClassWithProps, ViewClassWithoutProps } from "#voltis/modules/View/Types/ViewClass";
import type { View } from "#voltis/modules/View/View";

/**
 * Options for {@link HttpResponse.stream}.
 */
export type StreamOptions = {
    /**
     * The `Content-Type` for the streamed body. Always wins when provided;
     * when omitted (or explicitly `undefined` — the natural shape when the
     * source is a nullable header read), an existing `Content-Type` is left
     * untouched and `application/octet-stream` is set only if none is
     * present.
     */
    readonly contentType?: string | undefined;

    /** The response status. Defaults to the current status (200 untouched). */
    readonly status?: HttpStatus | undefined;
};

/**
 * Options for {@link HttpResponse.eventStream}.
 */
export type EventStreamOptions = {
    /**
     * Per-route override of the SSE heartbeat interval in milliseconds
     * (`http.streaming.heartbeatIntervalMs` otherwise; framework default
     * 15000). `0` disables heartbeats for this stream. A negative or
     * non-integer value throws {@link InvalidHeartbeatIntervalError}.
     */
    readonly heartbeatIntervalMs?: number | undefined;
};

export class HttpResponse
{
    // Appended to the text-based content types below so the on-wire
    // Content-Type carries an explicit UTF-8 charset.
    private static readonly CHARSET: string = "; charset=utf-8";

    // Representation metadata a 304 Not Modified must not carry (RFC 9110
    // §15.4.5). notModified() strips these; validator and caching headers
    // (ETag, Last-Modified, Cache-Control, Expires, Date, Vary) are kept.
    private static readonly HEADERS_STRIPPED_ON_NOT_MODIFIED: readonly string[] = [
        "Content-Type",
        "Content-Length",
        "Content-Encoding",
        "Content-Language",
        "Transfer-Encoding",
    ];

    private responseStatus: HttpStatus;
    private responseHeaders: Headers;
    private responseBody: Bun.BodyInit | null;
    private cookieJar: CookieJar;
    private abortBroker: RequestAbortBroker | null;
    private readonly streamingConfig: ResolvedStreamingConfig | null;
    // The engine behind the CURRENT streaming body, kept alongside the
    // readable it produced so the server's shutdown drain can reach the
    // stream's lifecycle (end it, classify SSE vs finite). Nulled whenever
    // replaceBody() swaps the streaming body out.
    private streamEngine: StreamedResponseBody | null;
    // Set by forbidSharedCaching(), and kept by reset(): an error rendered
    // for a request that read per-visitor data is no more shareable than
    // the response it replaced.
    private sharedCachingForbidden: boolean = false;
    // What view() renders through: null until Context.create attaches it,
    // and for good on a response built by hand. Kept by reset(): an error
    // page is rendered for the same request as the response it replaces.
    private viewRendering: RequestViewRendering | null;

    /**
     * Both parameters are framework wiring, threaded by `Context.create` on
     * real traffic: the per-request abort broker (shared with the request's
     * `signal`) and the resolved streaming settings. A bare
     * `new HttpResponse()` — tests, hand-built responses — works for
     * everything but `view()`: the streaming helpers lazily fall back to a
     * standalone broker and the framework heartbeat default, and `view()`
     * throws `ViewRenderingUnavailableError`, since a view cannot be
     * rendered with nothing to render it.
     */
    public constructor(
        abortBroker?: RequestAbortBroker,
        streamingConfig?: ResolvedStreamingConfig
    )
    {
        this.responseStatus = HttpStatus.OK;
        this.responseHeaders = new Headers();
        this.responseBody = null;
        this.cookieJar = new CookieJar();
        this.abortBroker = abortBroker ?? null;
        this.streamingConfig = streamingConfig ?? null;
        this.streamEngine = null;
        this.viewRendering = null;
    }

    /**
     * Give this response what `view()` renders through. Framework wiring:
     * `Context.create` calls it once, when the request's context exists,
     * since a rendered view reads the request's session through that
     * context. Handlers never call it.
     */
    public attachViewRendering(viewRendering: RequestViewRendering): void
    {
        this.viewRendering = viewRendering;
    }

    /**
     * Get the response status code
     */
    public get status(): HttpStatus
    {
        return this.responseStatus;
    }

    /**
     * Get the response headers
     */
    public get headers(): Headers
    {
        return this.responseHeaders;
    }

    /**
     * Get the response body
     */
    public get body(): Bun.BodyInit | null
    {
        return this.responseBody;
    }

    /**
     * Set the response status code
     */
    public setStatus(status: HttpStatus): this
    {
        this.responseStatus = status;
        return this;
    }

    /**
     * Set a response header
     */
    public setHeader(name: string, value: string): this
    {
        this.responseHeaders.set(name, value);
        return this;
    }

    /**
     * Set several response headers in one call — replace semantics per key,
     * identical to calling {@link setHeader} for each entry. The whole batch
     * is validated before any header is written: one invalid name or value
     * throws a `TypeError` naming the offending header (the platform's
     * original error rides on `cause`) and leaves the response's headers
     * untouched. Entries apply in the record's own iteration order, so keys
     * differing only by case target the same header and the last one wins.
     */
    public setHeaders(headers: Readonly<Record<string, string>>): this
    {
        const headerEntries = Object.entries(headers);

        this.assertValidHeaderEntries(headerEntries);

        for (const [headerName, headerValue] of headerEntries)
        {
            this.responseHeaders.set(headerName, headerValue);
        }

        return this;
    }

    /**
     * Append a response header value
     */
    public appendHeader(name: string, value: string): this
    {
        this.responseHeaders.append(name, value);
        return this;
    }

    /**
     * Append several response headers in one call — append semantics per key,
     * identical to calling {@link appendHeader} for each entry, with the same
     * validate-the-whole-batch-first contract as {@link setHeaders}. A record
     * carries at most one value per name, so appending several values to the
     * SAME header remains repeated {@link appendHeader} calls.
     */
    public appendHeaders(headers: Readonly<Record<string, string>>): this
    {
        const headerEntries = Object.entries(headers);

        this.assertValidHeaderEntries(headerEntries);

        for (const [headerName, headerValue] of headerEntries)
        {
            this.responseHeaders.append(headerName, headerValue);
        }

        return this;
    }

    /**
     * Remove a response header
     */
    public removeHeader(name: string): this
    {
        this.responseHeaders.delete(name);
        return this;
    }

    /**
     * Remove several response headers in one call — identical to calling
     * {@link removeHeader} for each name, with the same
     * validate-the-whole-batch-first contract as {@link setHeaders}. Names
     * that were never set are ignored, as with {@link removeHeader}.
     */
    public removeHeaders(...headerNames: string[]): this
    {
        this.assertValidHeaderNames(headerNames);

        for (const headerName of headerNames)
        {
            this.responseHeaders.delete(headerName);
        }

        return this;
    }

    /**
     * Guard for the bulk header mutators: replaying the batch against a
     * scratch `Headers` object applies the exact validation the real write
     * would, so an invalid entry throws before any header on the response has
     * been touched — the platform is the validator, never a hand-rolled
     * approximation that could drift from it.
     */
    private assertValidHeaderEntries(headerEntries: ReadonlyArray<readonly [string, string]>): void
    {
        const validationProbe = new Headers();

        for (const [headerName, headerValue] of headerEntries)
        {
            try
            {
                validationProbe.set(headerName, headerValue);
            }
            catch (validationError)
            {
                HttpResponse.failBatchValidation(headerName, validationError);
            }
        }
    }

    /**
     * Name-only twin of {@link assertValidHeaderEntries} for the removal
     * path — `Headers.delete` validates names exactly like the write paths.
     */
    private assertValidHeaderNames(headerNames: readonly string[]): void
    {
        const validationProbe = new Headers();

        for (const headerName of headerNames)
        {
            try
            {
                validationProbe.delete(headerName);
            }
            catch (validationError)
            {
                HttpResponse.failBatchValidation(headerName, validationError);
            }
        }
    }

    /**
     * Shared failure path for the batch-validation probes: rethrows as a
     * `TypeError` naming the offending header — the one thing a caller of a
     * bulk call needs to act on — with the platform's original error as
     * `cause`. The name is JSON-stringified because a rejected name can
     * itself carry control characters and this message lands in logs; the
     * header's VALUE is deliberately never echoed, since a rejected value is
     * exactly the kind of payload (CRLF injection) that must not be copied
     * into log output.
     */
    private static failBatchValidation(headerName: string, validationError: unknown): never
    {
        throw new TypeError(
            `Header ${JSON.stringify(headerName)} was rejected by the batch validation.`,
            { cause: validationError }
        );
    }

    /**
     * Set the response body. Non-stream bodies are forwarded to the wire
     * verbatim. A `ReadableStream` set here is armed with the same
     * transport lifecycle as {@link stream}'s relay form — lazy start,
     * idle-timeout handling, client-disconnect propagation into
     * `request.signal`, upstream cancellation, and mid-stream failure
     * containment — but with ZERO header opinions: no default
     * `Content-Type`, no status change, nothing removed. It is the
     * header-silent escape hatch for when every header is already exactly
     * as wanted; prefer {@link stream} / {@link eventStream}, which manage
     * the header side too. Stream chunks must be `Uint8Array` or `string`,
     * as with the relay form.
     */
    public setBody(body: Bun.BodyInit | null): this
    {
        if (body instanceof ReadableStream)
        {
            // Re-setting the current body must not wrap it in a second
            // engine and discard the original mid-flight.
            if (body === this.responseBody)
            {
                return this;
            }

            const engine = StreamedResponseBody.forSource(body, this.resolveAbortBroker());
            this.replaceBody(engine.readable);
            this.streamEngine = engine;
            return this;
        }

        this.replaceBody(body);
        return this;
    }

    /**
     * Set the Content-Type header
     */
    public setContentType(contentType: string): this
    {
        this.responseHeaders.set("Content-Type", contentType);
        return this;
    }

    /**
     * Send an HTML response
     */
    public html(content: string, status: HttpStatus = HttpStatus.OK): this
    {
        this.responseStatus = status;
        this.replaceBody(content);
        this.responseHeaders.set("Content-Type", MediaType.Html + HttpResponse.CHARSET);
        return this;
    }

    /**
     * Send a server-rendered view as an HTML response. The view class
     * and its props are given together, so a missing or misspelt prop is
     * a compile error here:
     *
     *     return context.response.view(CartView, { cart });
     *
     * A view that takes no props is given alone, and either form takes a
     * status last:
     *
     *     return context.response.view(NotFoundView, HttpStatus.NOT_FOUND);
     *
     * The view is rendered at this call, not when the response is sent,
     * so an error in a template is thrown here, inside the handler.
     */
    public view<PropsType extends object>(
        viewClass: ViewClassWithProps<PropsType>,
        props: PropsType,
        status?: HttpStatus
    ): this;
    public view(viewClass: ViewClassWithoutProps, status?: HttpStatus): this;
    public view(
        viewClass: new (...propsArgument: never[]) => View<object>,
        propsOrStatus?: object | HttpStatus,
        status?: HttpStatus
    ): this
    {
        if (this.viewRendering === null)
        {
            throw new ViewRenderingUnavailableError();
        }

        // The overloads above hold the class and its props to each other;
        // this signature only has to accept both of them.
        const construct = viewClass as new (props?: object) => View<object>;
        const renderedView = typeof propsOrStatus === "object" ? new construct(propsOrStatus) : new construct();
        const resolvedStatus = typeof propsOrStatus === "number" ? propsOrStatus : status ?? HttpStatus.OK;

        return this.html(this.viewRendering.render(renderedView), resolvedStatus);
    }

    /**
     * Send a JSON response.
     *
     * A value with no JSON form is refused before the status, body or
     * headers change. One that refers back to itself throws
     * {@link ResponseCycleError}, naming the property that closes the
     * cycle: loaded objects returned as they are are the usual cause,
     * so shape them with a `Resource` first. `undefined`, a function or
     * a symbol, which `JSON.stringify` writes as nothing, throws
     * {@link EmptyJsonResponseError} rather than sending an empty body.
     */
    public json(data: unknown, status: HttpStatus = HttpStatus.OK): this
    {
        const serialisedBody = HttpResponse.serialiseJson(data);

        this.responseStatus = status;
        this.replaceBody(serialisedBody);
        this.responseHeaders.set("Content-Type", MediaType.Json + HttpResponse.CHARSET);
        return this;
    }

    /**
     * Send a plain text response
     */
    public text(content: string, status: HttpStatus = HttpStatus.OK): this
    {
        this.responseStatus = status;
        this.replaceBody(content);
        this.responseHeaders.set("Content-Type", MediaType.Text + HttpResponse.CHARSET);
        return this;
    }

    /**
     * Send a JS object serialised to XML — the XML counterpart to `json()`'s
     * `JSON.stringify`. Sets `application/xml; charset=utf-8`.
     *
     * Every value is escaped by {@link XmlSerialiser}, so `<`, `&`, `>`, and
     * quotes in element text or attribute values can never break out of the
     * document or inject markup. A key is written as an element or attribute
     * name, which cannot be escaped, so a key that is not a valid XML name
     * throws `InvalidXmlNameError` and the response is left as it was. This
     * is the safe, default way to emit XML and
     * the one to reach for unless you specifically hold pre-built XML as a
     * string — in which case use {@link xmlRaw} (and read its safety contract).
     *
     *     context.response.xml({ user: { "@_id": 1, name: "Al" } });
     *     // -> <user id="1"><name>Al</name></user>
     */
    public xml(data: object, status: HttpStatus = HttpStatus.OK): this
    {
        const serialisedBody = XmlSerialiser.serialise(data);

        this.responseStatus = status;
        this.replaceBody(serialisedBody);
        this.responseHeaders.set("Content-Type", MediaType.Xml + HttpResponse.CHARSET);
        return this;
    }

    /**
     * Send a pre-built XML **string** verbatim, with `application/xml;
     * charset=utf-8`. The string is written byte-for-byte — Voltis does **not**
     * parse, validate, or escape it.
     *
     * This is the escape hatch for XML you already hold as a string: rendered
     * from a template, produced by another system, or cached. **The caller owns
     * safety on this path** — the string must be well-formed XML, and any
     * user-controlled data interpolated into it must already be escaped, or you
     * risk malformed output and markup injection when the payload is rendered.
     * To emit XML from data safely, pass an object to {@link xml} instead, which
     * escapes every value for you.
     *
     *     const cached = `<?xml version="1.0"?><status>ok</status>`;
     *     context.response.xmlRaw(cached);   // sent as-is
     */
    public xmlRaw(xml: string, status: HttpStatus = HttpStatus.OK): this
    {
        this.responseStatus = status;
        this.replaceBody(xml);
        this.responseHeaders.set("Content-Type", MediaType.Xml + HttpResponse.CHARSET);
        return this;
    }

    /**
     * Send an empty response with a status code. Defaults to 204 No Content.
     *
     *     context.response.empty();     // 204 No Content
     *     context.response.empty(200);  // 200 OK with no body
     *
     * For the "no content" semantic specifically, the {@link noContent} alias reads
     * more clearly.
     */
    public empty(status: HttpStatus = HttpStatus.NO_CONTENT): this
    {
        this.responseStatus = status;
        this.replaceBody(null);
        return this;
    }

    /**
     * Semantic alias for {@link empty} with a 204 No Content status. Prefer
     * {@link empty} in code unless the "no content" semantic is the specific
     * contract you want to highlight (e.g. `DELETE` responses, fire-and-forget
     * webhook acknowledgements).
     *
     *     return context.response.noContent();           // 204 No Content
     *     // equivalent to:
     *     return context.response.empty();               // 204 No Content
     *     return context.response.empty(HttpStatus.NO_CONTENT);
     */
    public noContent(): this
    {
        return this.empty(HttpStatus.NO_CONTENT);
    }

    /**
     * Send a streamed response body. Accepts either a producer callback
     * that receives a {@link StreamWriter}, or an existing `ReadableStream`
     * (e.g. an upstream `fetch` body) to relay through:
     *
     *     // Producer callback — chunked generation:
     *     return context.response.stream(async (stream) =>
     *     {
     *         for await (const row of exportRows())
     *         {
     *             await stream.write(serialiseCsvRow(row));
     *         }
     *     }, { contentType: "text/csv" });
     *
     *     // Relay — pass an upstream body straight through:
     *     const upstream = await fetch(assetUrl, { signal: context.request.signal });
     *     return context.response.stream(upstream.body!);
     *
     * The full transport lifecycle this arms — shared with a raw
     * `setBody(readable)`, which differs only in touching no headers: the
     * producer runs lazily (only once the client actually consumes — never
     * for HEAD or a discarded body), Bun's idle timeout is disabled for
     * the request, client disconnect cancels the stream AND aborts
     * `request.signal` (and any relayed upstream source), and a mid-stream
     * producer failure is logged once and terminates the stream as
     * detectable truncation. The response status and all headers are
     * committed before the first chunk — a producer failure can never
     * become an error response.
     *
     * No proxy-buffering headers are set here (buffering is often desirable
     * for downloads) — that is {@link eventStream}'s job for SSE.
     */
    public stream(source: StreamCallback | ReadableStream<Uint8Array | string>, options?: StreamOptions): this
    {
        const engine = source instanceof ReadableStream
            ? StreamedResponseBody.forSource(source, this.resolveAbortBroker())
            : StreamedResponseBody.forCallback(source, this.resolveAbortBroker());

        if (options?.status !== undefined)
        {
            this.responseStatus = options.status;
        }

        if (options?.contentType !== undefined)
        {
            this.responseHeaders.set("Content-Type", options.contentType);
        }
        else if (this.responseHeaders.has("Content-Type") === false)
        {
            this.responseHeaders.set("Content-Type", MediaType.OctetStream);
        }

        // A pre-set Content-Length is stale by definition here — the body's
        // length is unknown at arm time, and the transport stamps the true
        // framing itself. Removing it keeps the header read-model honest
        // for after-middleware and logging (set one AFTER stream() in the
        // rare case the total length is genuinely known).
        this.responseHeaders.delete("Content-Length");

        this.replaceBody(engine.readable);
        this.streamEngine = engine;
        return this;
    }

    /**
     * Send a server-sent event stream (`text/event-stream`). The callback
     * receives an {@link EventStreamWriter}; the stream auto-closes when it
     * resolves:
     *
     *     return context.response.eventStream(async (stream) =>
     *     {
     *         const completion = await llm.stream(prompt, { signal: stream.signal });
     *
     *         for await (const token of completion)
     *         {
     *             await stream.send({ token }, { event: "token" });
     *         }
     *     });
     *
     * Proxy-safe out of the box — set at call time (so a handler or
     * after-middleware may still override, last write wins):
     * `Content-Type: text/event-stream; charset=utf-8`,
     * `Cache-Control: private, no-cache, no-transform` (for this client
     * alone, never cached, and never transformed or compressed by an
     * intermediary), and
     * `X-Accel-Buffering: no` (disables Nginx per-response buffering
     * without touching nginx.conf). Heartbeat comment frames are written
     * every `http.streaming.heartbeatIntervalMs` (default 15000 ms;
     * override per-route via the option, `0` disables) — they hold
     * connections open through proxy idle timeouts AND detect dead
     * connections: a failed heartbeat write aborts `request.signal`.
     * The framework never sets hop-by-hop headers (`Connection`,
     * `Keep-Alive`, `Transfer-Encoding`) — the transport owns framing.
     *
     * For reconnect support, stamp events with ids and read
     * `request.lastEventId()` on the next request to resume.
     */
    public eventStream(callback: EventStreamCallback, options?: EventStreamOptions): this
    {
        const heartbeatIntervalMs = this.resolveHeartbeatInterval(options?.heartbeatIntervalMs);
        const engine = StreamedResponseBody.forEventStream(callback, this.resolveAbortBroker(), heartbeatIntervalMs);

        this.responseStatus = HttpStatus.OK;
        this.responseHeaders.set("Content-Type", MediaType.EventStream + HttpResponse.CHARSET);
        this.responseHeaders.set("Cache-Control", "private, no-cache, no-transform");
        this.responseHeaders.set("X-Accel-Buffering", "no");
        // Defensive: a stale Content-Length from earlier handler work would
        // contradict the chunked stream framing.
        this.responseHeaders.delete("Content-Length");

        this.replaceBody(engine.readable);
        this.streamEngine = engine;
        return this;
    }

    /**
     * Set the `Last-Modified` response header (RFC 7232 §2.2). Takes
     * an {@link Instant} and emits the value in the RFC 7231
     * IMF-fixdate form the wire format requires.
     *
     * Typically paired with a conditional GET: {@link isNotModified}
     * reads `Last-Modified` off the response and compares it with the
     * request's `If-Modified-Since` to decide whether a `304 Not
     * Modified` may be sent. Setting it on cacheable responses is what
     * enables that check. (An automatic conditional-request middleware
     * is still future; the primitive is manual today.)
     */
    public lastModified(instant: Instant): this
    {
        this.responseHeaders.set("Last-Modified", instant.toHttpDate());
        return this;
    }

    /**
     * Set the `Expires` response header (RFC 7234 §5.3). Takes an
     * {@link Instant} and emits the value in the RFC 7231 IMF-fixdate
     * form.
     *
     * `Expires` is the legacy companion to `Cache-Control: max-age=...`
     * — modern caches prefer `max-age` when both are present, so prefer
     * {@link cacheControl} for new code; `Expires` is still meaningful
     * for clients that don't understand `Cache-Control` (and is the
     * format browser cookies use when persisting via the `Expires=`
     * attribute).
     */
    public expires(instant: Instant): this
    {
        this.responseHeaders.set("Expires", instant.toHttpDate());
        return this;
    }

    /**
     * Set the `Date` response header explicitly (RFC 7231 §7.1.1.2).
     * Takes an {@link Instant} and emits the value in the RFC 7231
     * IMF-fixdate form.
     *
     * The framework auto-stamps `Date` on every outbound response
     * using `Clock.now()`, so calling this is only necessary when a
     * specific value is needed — proxying an upstream response,
     * echoing back a partner system's timestamp, or pinning the
     * header from a test fixture. The auto-stamp respects an
     * explicit `Date` header and leaves it unchanged.
     */
    public date(instant: Instant): this
    {
        this.responseHeaders.set("Date", instant.toHttpDate());
        return this;
    }

    /**
     * Set the `ETag` response header (RFC 9110 §8.8.3) from an opaque value.
     *
     * Pass the bare opaque value — the surrounding quotes are added for you.
     * A strong validator is emitted by default; pass `{ weak: true }` for a
     * weak (`W/"..."`) validator, appropriate when byte-for-byte equality is
     * not guaranteed (e.g. semantically-equivalent representations).
     *
     *     context.response.json(user).etag(user.versionHash);
     *     context.response.json(feed).etag(feedHash, { weak: true });
     *
     * Pairs with {@link isNotModified} to short-circuit an unchanged response
     * to `304 Not Modified`. Throws `InvalidEntityTagError` if the value
     * contains characters illegal in an entity-tag.
     */
    public etag(value: string, options?: { weak?: boolean }): this
    {
        this.responseHeaders.set("ETag", EntityTag.create(value, options).toHeaderValue());
        return this;
    }

    /**
     * Set the `Cache-Control` response header (RFC 9111) from a
     * {@link CacheControl} directive set.
     *
     *     context.response
     *         .json(asset)
     *         .cacheControl(CacheControl.public().maxAge(31536000).immutable());
     *
     * For the common "never store this" case, {@link noStore} is a shortcut.
     */
    public cacheControl(directives: CacheControl): this
    {
        this.responseHeaders.set("Cache-Control", directives.toHeaderValue());
        return this;
    }

    /**
     * Shortcut for `cacheControl(CacheControl.noStore())` — sets
     * `Cache-Control: no-store`, instructing every cache never to store the
     * response. Use for responses carrying sensitive data.
     *
     *     return context.response.json(account).noStore();
     */
    public noStore(): this
    {
        return this.cacheControl(CacheControl.noStore());
    }

    /**
     * Set the `CDN-Cache-Control` response header (RFC 9213) from a
     * {@link CacheControl} directive set: what a CDN may do with the
     * response, leaving `Cache-Control` to say what browsers may. It takes
     * the same directives, so a page can be cached at the CDN alone:
     *
     *     context.response
     *         .html(page)
     *         .cdnCacheControl(CacheControl.public().maxAge(300));
     *
     * A response that sets a cookie, or reads the session, never leaves
     * with this header: the framework removes it as the response is
     * finalised, and logs a warning naming the route, once per route.
     */
    public cdnCacheControl(directives: CacheControl): this
    {
        this.responseHeaders.set("CDN-Cache-Control", directives.toHeaderValue());
        return this;
    }

    /**
     * Mark this response as built for one visitor, so no shared cache (a
     * CDN, a proxy) may store it, whatever cache headers it carries when
     * it is finalised. Reading the session marks a response by itself; call
     * this for a response personalised some other way, such as by an
     * `Authorization` header. The mark cannot be taken back, and an error
     * rendered in the response's place keeps it.
     */
    public forbidSharedCaching(): this
    {
        this.sharedCachingForbidden = true;
        return this;
    }

    /**
     * Whether {@link forbidSharedCaching} marked this response. Framework
     * wiring: the kernel reads it as it finalises the cache headers.
     */
    public get isSharedCachingForbidden(): boolean
    {
        return this.sharedCachingForbidden;
    }

    /**
     * Accumulate one or more header names into the `Vary` response header,
     * merging with any already present rather than overwriting them — so
     * contributions from CORS, content negotiation, and (later) compression
     * coexist. Names are de-duplicated case-insensitively; a `*` collapses the
     * header to `Vary: *` and sticks. This is the only sanctioned way to set
     * `Vary`; prefer it over `setHeader("Vary", ...)`, which overwrites.
     *
     *     context.response.json(payload).vary("Accept");
     */
    public vary(...headerNames: string[]): this
    {
        const merged = VaryHeader.parse(this.responseHeaders.get("Vary")).add(...headerNames);
        const headerValue = merged.toHeaderValue();

        if (headerValue === null)
        {
            this.responseHeaders.delete("Vary");
        }
        else
        {
            this.responseHeaders.set("Vary", headerValue);
        }

        return this;
    }

    /**
     * The header names currently in the `Vary` header, in order: `["*"]` when
     * the header is `*`, the names otherwise, or `[]` when absent.
     */
    public getVary(): readonly string[]
    {
        return VaryHeader.parse(this.responseHeaders.get("Vary")).toArray();
    }

    /**
     * Report whether the client's cached copy is still fresh for this request
     * — i.e. whether a `304 Not Modified` may be sent instead of the full body
     * (RFC 9110 §13). The request's `If-None-Match` / `If-Modified-Since`
     * preconditions are evaluated against this response's current validators
     * (its `ETag` / `Last-Modified` headers), so set those first via
     * {@link etag} / {@link lastModified}.
     *
     * By default this is a pure predicate with no side effects. Pass
     * `{ convertToNotModified: true }` to also rewrite this response into a 304
     * (via {@link notModified}) when the result is `true`, so one call both
     * checks and applies:
     *
     *     context.response.json(user).etag(user.versionHash);
     *
     *     // Pure check — apply the 304 yourself:
     *     if (context.response.isNotModified(context.request))
     *     {
     *         return context.response.notModified();
     *     }
     *
     *     // Or check-and-convert in a single call:
     *     context.response.isNotModified(context.request, { convertToNotModified: true });
     *     return context.response;
     */
    public isNotModified(request: HttpRequest, options?: { convertToNotModified?: boolean }): boolean
    {
        const notModified = new ConditionalRequestEvaluator(request).isNotModified(
            this.responseHeaders.get("ETag"),
            this.responseHeaders.get("Last-Modified")
        );

        if (notModified === true && options?.convertToNotModified === true)
        {
            this.notModified();
        }

        return notModified;
    }

    /**
     * Rewrite this response into a `304 Not Modified` (RFC 9110 §15.4.5): set
     * the status to 304, clear the body, and strip the representation metadata
     * a 304 must not carry (`Content-Type`, `Content-Length`,
     * `Content-Encoding`, `Content-Language`, `Transfer-Encoding`). Validator
     * and caching headers (`ETag`, `Last-Modified`, `Cache-Control`, `Expires`,
     * `Date`, `Vary`, `Content-Location`) are deliberately preserved.
     *
     * Clearing the body is mandatory, not cosmetic: 304 is a null-body status,
     * so the underlying `Response` throws if constructed with a body.
     *
     * Usually reached via `isNotModified(request, { convertToNotModified: true })`
     * or `if (response.isNotModified(request)) return response.notModified();`.
     */
    public notModified(): this
    {
        this.responseStatus = HttpStatus.NOT_MODIFIED;
        this.replaceBody(null);

        for (const headerName of HttpResponse.HEADERS_STRIPPED_ON_NOT_MODIFIED)
        {
            this.responseHeaders.delete(headerName);
        }

        return this;
    }

    /**
     * Send a redirect response
     */
    public redirect(url: string, status: HttpStatus = HttpStatus.FOUND): this
    {
        this.responseStatus = status;
        this.responseHeaders.set("Location", url);
        this.replaceBody(null);
        return this;
    }

    /**
     * Queue a cookie to be written on the response. The actual `Set-Cookie`
     * header is emitted at response finalisation (after the handler and all
     * middleware), where the value is encrypted / signed per policy. Queuing
     * is last-write-wins by name + path + domain.
     *
     *     // Simple form — encrypted by default (unless excepted in config):
     *     context.response.cookie("session", sessionId);
     *
     *     // Builder form — full control over mode and attributes:
     *     context.response.cookie(
     *         Cookie.create("locale", "en-GB").signed().sameSite(CookieSameSite.Lax)
     *     );
     */
    public cookie(cookie: Cookie): this;
    public cookie(name: string, value: string): this;
    public cookie(cookieOrName: Cookie | string, value?: string): this
    {
        const cookie = typeof cookieOrName === "string"
            ? Cookie.create(cookieOrName, value ?? "")
            : cookieOrName;

        this.cookieJar.queue(cookie);
        return this;
    }

    /**
     * Queue a cookie for deletion — a plain, empty cookie with `Max-Age=0`.
     * To actually delete the cookie the browser holds, the `domain` and `path`
     * MUST match those it was set with (a mismatch leaves the original in
     * place), so pass the same values here that were used to set it. Omit them
     * to target a cookie set with the default scope (host-only, `Path=/`).
     *
     *     context.response.expireCookie("session");
     *     context.response.expireCookie("session", { domain: "example.com", path: "/admin" });
     *
     * A `__Host-` / `__Secure-` cookie can only be deleted by a `Set-Cookie`
     * that itself satisfies the prefix rules — the browser rejects (and so
     * ignores) a non-compliant one, silently leaving the cookie in place. The
     * deletion is therefore forced `Secure` for both prefixes, and `Path=/`
     * with no `Domain` for `__Host-`. A `__Host-` cookie's scope is fixed, so
     * the `path` / `domain` options are ignored for those names.
     */
    public expireCookie(name: string, options?: { domain?: string; path?: string }): this
    {
        let cookie = Cookie.create(name, "").plain().maxAge(0);

        // A prefixed name must carry its required attributes or the browser
        // rejects the whole Set-Cookie and the cookie is never deleted. Forcing
        // them here also keeps the deletion valid under the outbound prefix
        // check in every environment — including dev, where secure:"auto" is off.
        if (CookiePrefix.requiresSecure(name) === true)
        {
            cookie = cookie.secure();
        }

        if (CookiePrefix.isHostScoped(name) === true)
        {
            // __Host- is fixed-scope: Path=/, host-only, no Domain. The scope is
            // not the caller's to vary, so the path / domain options don't apply.
            cookie = cookie.path("/");
        }
        else
        {
            if (options?.path !== undefined)
            {
                cookie = cookie.path(options.path);
            }

            if (options?.domain !== undefined)
            {
                cookie = cookie.domain(options.domain);
            }
        }

        this.cookieJar.queue(cookie);
        return this;
    }

    /**
     * The cookies currently queued on this response, in insertion order.
     * Framework wiring — the `CookieManager` drains this at finalisation to
     * write the `Set-Cookie` headers. Handlers queue via {@link cookie} /
     * {@link expireCookie} rather than reading this.
     */
    public queuedCookies(): readonly Cookie[]
    {
        return this.cookieJar.all();
    }

    /**
     * Whether any cookie is queued on this response. Framework wiring, as
     * {@link queuedCookies} is: the kernel reads it to skip the cookie
     * flush on a response that writes none.
     */
    public hasQueuedCookies(): boolean
    {
        return this.cookieJar.size > 0;
    }

    /**
     * Reset all response state back to defaults.
     * Called before sending an error response to prevent partial handler state
     * (headers, body, status) from leaking into the error response. The one
     * thing kept is the {@link forbidSharedCaching} mark.
     */
    public reset(): this
    {
        this.responseStatus = HttpStatus.OK;
        this.responseHeaders = new Headers();
        // Routed through replaceBody so a pending streamed body is cancelled
        // (its producer signalled, heartbeat never scheduled) rather than
        // silently dropped when the error path resets the response.
        this.replaceBody(null);
        // Discard queued cookies too — consistent with this method's purpose of
        // preventing partial handler state (here, cookies the handler queued
        // before throwing) from leaking onto the error response.
        this.cookieJar = new CookieJar();
        return this;
    }

    /**
     * Whether the current body is a `ReadableStream` — true for the
     * {@link stream} / {@link eventStream} helpers AND for a raw
     * `setBody(readable)`. Derived from the body itself (no flag to go
     * stale): every discard path nulls the body, so this flips false with
     * it. Read by the server to disable the per-request idle timeout, and
     * useful to middleware that must not touch streamed bodies.
     */
    public get hasStreamingBody(): boolean
    {
        return this.responseBody instanceof ReadableStream;
    }

    /**
     * The engine behind the current streaming body, or `null` for buffered
     * bodies. Framework wiring — read by the server's fetch closure to
     * register in-flight streams with the shutdown drain (see
     * {@link queuedCookies} for the public-but-framework-facing pattern).
     * Guarded on {@link hasStreamingBody} so a stale reference can never
     * outlive the body it belonged to.
     */
    public get streamedBodyEngine(): StreamedResponseBody | null
    {
        return this.hasStreamingBody === true ? this.streamEngine : null;
    }

    /**
     * Discard the body while leaving status and headers untouched.
     * Framework wiring — the kernel calls this on the HEAD branch so a
     * streamed body is properly cancelled (its producer never runs) rather
     * than silently dropped; see {@link queuedCookies} for the pattern of
     * public-but-framework-facing methods.
     */
    public discardBody(): this
    {
        this.replaceBody(null);
        return this;
    }

    /**
     * The single point every body write funnels through. When the outgoing
     * body is an unconsumed `ReadableStream`, it is cancelled with the
     * framework's discard sentinel so its producer is signalled, any
     * relayed upstream source is released, and — crucially — the request's
     * abort signal is NOT fired (a discard is not a client disconnect).
     * Behaviour-neutral for every non-stream body.
     */
    private replaceBody(nextBody: Bun.BodyInit | null): void
    {
        const currentBody = this.responseBody;

        if (currentBody instanceof ReadableStream && currentBody !== nextBody)
        {
            // The outgoing stream's engine no longer backs this response —
            // whichever arm site called in sets the replacement afterwards.
            this.streamEngine = null;

            if (currentBody.locked === false)
            {
                void currentBody.cancel(StreamedResponseBody.bodyDiscardedReason).catch((cancelError: unknown) =>
                {
                    // Every stream body is an engine's readable, which a
                    // discard ends without throwing, so this rejects only
                    // for a stream that has already errored (a finite
                    // stream the shutdown drain ended before anyone read
                    // it): the replacement body is used either way.
                    log().channel("HTTP").debug(
                        "Cancelling a discarded streamed response body failed — the replacement body is used regardless.",
                        {
                            ...(this.abortBroker?.describeRequest() ?? {}),
                            error: ThrownValueDescriber.messageOf(cancelError),
                        }
                    );
                });
            }
        }

        this.responseBody = nextBody;
    }

    /**
     * `JSON.stringify`, refusing a value it cannot write: a failure is
     * explained by {@link explainSerialisationFailure}, and a value
     * written as nothing is refused rather than sent as an empty body
     * under a JSON content type.
     */
    private static serialiseJson(data: unknown): string
    {
        // JSON.stringify returns undefined for a value it writes as
        // nothing, which its declared return type does not show.
        let serialisedBody: string | undefined;

        try
        {
            serialisedBody = JSON.stringify(data);
        }
        catch (serialisationError)
        {
            throw HttpResponse.explainSerialisationFailure(data, serialisationError);
        }

        if (serialisedBody === undefined)
        {
            throw new EmptyJsonResponseError(HttpResponse.emptyJsonValueKindOf(data));
        }

        return serialisedBody;
    }

    /**
     * The error `json()` throws when `JSON.stringify` fails: a
     * `ResponseCycleError` when the failure was a cycle, naming the path
     * that closes it, and the failure as it was otherwise (a BigInt, a
     * `toJSON()` or getter that threw). A `TypeError` is the only
     * failure a cycle produces, so the locator walks the value only
     * then, and a value that serialises pays nothing. The walk re-reads
     * the value, so this holds for a value that reads the same each
     * time: one whose getter threw a `TypeError` on the first read only,
     * and holds a cycle beyond it, is reported as that cycle, with the
     * getter's error as its cause.
     */
    private static explainSerialisationFailure(data: unknown, serialisationError: unknown): unknown
    {
        if ((serialisationError instanceof TypeError) === false)
        {
            return serialisationError;
        }

        let cycle: JsonCycle | null;

        try
        {
            cycle = JsonCycleLocator.findCycle(data);
        }
        catch
        {
            // The walk re-runs the toJSON() methods, getters and
            // coercions the serialisation ran, so one that threw there
            // throws here again: the serialisation's failure is the one
            // to report, as it was.
            return serialisationError;
        }

        return cycle === null
            ? serialisationError
            : new ResponseCycleError(cycle.path, cycle.referencedPath, serialisationError);
    }

    /** Which kind of value `JSON.stringify` wrote as nothing, read from the value `json()` was given. */
    private static emptyJsonValueKindOf(data: unknown): EmptyJsonValueKind
    {
        if (data === undefined)
        {
            return "undefined";
        }
        else if (typeof data === "function")
        {
            return "function";
        }
        else if (typeof data === "symbol")
        {
            return "symbol";
        }

        return "to-json-result";
    }

    // The streaming helpers need a broker even on hand-built responses
    // (unit tests, headless boots) — created lazily so buffered responses
    // never allocate one.
    private resolveAbortBroker(): RequestAbortBroker
    {
        if (this.abortBroker === null)
        {
            this.abortBroker = RequestAbortBroker.standalone();
        }

        return this.abortBroker;
    }

    private resolveHeartbeatInterval(perRouteOverride: number | undefined): number
    {
        if (perRouteOverride !== undefined)
        {
            if (Number.isInteger(perRouteOverride) === false || perRouteOverride < 0)
            {
                throw new InvalidHeartbeatIntervalError(
                    "The 'heartbeatIntervalMs' eventStream option",
                    perRouteOverride
                );
            }

            return perRouteOverride;
        }

        return this.streamingConfig?.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    }

    /**
     * Convert to a Bun-compatible Response object
     */
    public toBunResponse(): Response
    {
        return new Response(this.responseBody, {
            status: this.responseStatus,
            headers: this.responseHeaders,
        });
    }
}
