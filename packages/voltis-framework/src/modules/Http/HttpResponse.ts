import type { Instant } from "@voltis/modules/DateTime/Instant";
import { ConditionalRequestEvaluator } from "@voltis/modules/Http/Conditional/ConditionalRequestEvaluator";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MediaType } from "@voltis/modules/Http/Enums/MediaType";
import { CacheControl } from "@voltis/modules/Http/Headers/CacheControl";
import { EntityTag } from "@voltis/modules/Http/Headers/EntityTag";
import { VaryHeader } from "@voltis/modules/Http/Headers/VaryHeader";
import { XmlSerialiser } from "@voltis/modules/Http/Xml/XmlSerialiser";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieJar } from "@voltis/modules/Http/Cookies/CookieJar";
import { CookiePrefix } from "@voltis/modules/Http/Cookies/CookiePrefix";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";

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

    public constructor()
    {
        this.responseStatus = HttpStatus.OK;
        this.responseHeaders = new Headers();
        this.responseBody = null;
        this.cookieJar = new CookieJar();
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
     * Append a response header value
     */
    public appendHeader(name: string, value: string): this
    {
        this.responseHeaders.append(name, value);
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
     * Set the response body
     */
    public setBody(body: Bun.BodyInit | null): this
    {
        this.responseBody = body;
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
        this.responseBody = content;
        this.responseHeaders.set("Content-Type", MediaType.Html + HttpResponse.CHARSET);
        return this;
    }

    /**
     * Send a JSON response
     */
    public json(data: unknown, status: HttpStatus = HttpStatus.OK): this
    {
        this.responseStatus = status;
        this.responseBody = JSON.stringify(data);
        this.responseHeaders.set("Content-Type", MediaType.Json + HttpResponse.CHARSET);
        return this;
    }

    /**
     * Send a plain text response
     */
    public text(content: string, status: HttpStatus = HttpStatus.OK): this
    {
        this.responseStatus = status;
        this.responseBody = content;
        this.responseHeaders.set("Content-Type", MediaType.Text + HttpResponse.CHARSET);
        return this;
    }

    /**
     * Send a JS object serialised to XML — the XML counterpart to `json()`'s
     * `JSON.stringify`. Sets `application/xml; charset=utf-8`.
     *
     * Every value is escaped by {@link XmlSerialiser}, so `<`, `&`, `>`, and
     * quotes in element text or attribute values can never break out of the
     * document or inject markup. This is the safe, default way to emit XML and
     * the one to reach for unless you specifically hold pre-built XML as a
     * string — in which case use {@link xmlRaw} (and read its safety contract).
     *
     *     context.response.xml({ user: { "@_id": 1, name: "Al" } });
     *     // -> <user id="1"><name>Al</name></user>
     */
    public xml(data: object, status: HttpStatus = HttpStatus.OK): this
    {
        this.responseStatus = status;
        this.responseBody = XmlSerialiser.serialise(data);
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
        this.responseBody = xml;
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
        this.responseBody = null;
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
        this.responseBody = null;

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
        this.responseBody = null;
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
     *         Cookie.create("XSRF-TOKEN", token).signed().sameSite(CookieSameSite.Lax)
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
     * Reset all response state back to defaults.
     * Called before sending an error response to prevent partial handler state
     * (headers, body, status) from leaking into the error response.
     */
    public reset(): this
    {
        this.responseStatus = HttpStatus.OK;
        this.responseHeaders = new Headers();
        this.responseBody = null;
        // Discard queued cookies too — consistent with this method's purpose of
        // preventing partial handler state (here, cookies the handler queued
        // before throwing) from leaking onto the error response.
        this.cookieJar = new CookieJar();
        return this;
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
