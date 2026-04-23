import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class HttpResponse
{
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
        this.responseHeaders.set("Content-Type", "text/html; charset=utf-8");
        return this;
    }

    /**
     * Send a JSON response
     */
    public json(data: unknown, status: HttpStatus = HttpStatus.OK): this
    {
        this.responseStatus = status;
        this.responseBody = JSON.stringify(data);
        this.responseHeaders.set("Content-Type", "application/json; charset=utf-8");
        return this;
    }

    /**
     * Send a plain text response
     */
    public text(content: string, status: HttpStatus = HttpStatus.OK): this
    {
        this.responseStatus = status;
        this.responseBody = content;
        this.responseHeaders.set("Content-Type", "text/plain; charset=utf-8");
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
