import type { Instant } from "@voltis/modules/DateTime/Instant";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MediaType } from "@voltis/modules/Http/Enums/MediaType";
import { XmlSerialiser } from "@voltis/modules/Http/Xml/XmlSerialiser";

export class HttpResponse
{
    // Appended to the text-based content types below so the on-wire
    // Content-Type carries an explicit UTF-8 charset.
    private static readonly CHARSET: string = "; charset=utf-8";

    private responseStatus: HttpStatus;
    private responseHeaders: Headers;
    private responseBody: Bun.BodyInit | null;

    public constructor()
    {
        this.responseStatus = HttpStatus.OK;
        this.responseHeaders = new Headers();
        this.responseBody = null;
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
     * Typically paired with a conditional GET — the future
     * conditional-request middleware reads `Last-Modified` off the
     * response and compares it with the request's `If-Modified-Since`
     * to short-circuit to a `304 Not Modified`. Setting it on every
     * cacheable response is what makes that middleware work.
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
     * — modern caches prefer `max-age` when both are present, but
     * `Expires` is still meaningful for clients that don't understand
     * `Cache-Control` (and is the format browser cookies use when
     * persisting via the `Expires=` attribute).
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
     * Reset all response state back to defaults.
     * Called before sending an error response to prevent partial handler state
     * (headers, body, status) from leaking into the error response.
     */
    public reset(): this
    {
        this.responseStatus = HttpStatus.OK;
        this.responseHeaders = new Headers();
        this.responseBody = null;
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
