import { HttpMethod, isHttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpRequestBody } from "@voltis/modules/Http/HttpRequestBody";

export class HttpRequest
{
    private readonly requestMethod: HttpMethod;
    private readonly requestUrl: URL;
    private readonly requestHeaders: Headers;
    private readonly bodyInstance: HttpRequestBody;

    private constructor(
        method: HttpMethod,
        url: URL,
        headers: Headers,
        body: HttpRequestBody
    )
    {
        this.requestMethod = method;
        this.requestUrl = url;
        this.requestHeaders = headers;
        this.bodyInstance = body;
    }

    /**
     * Create a Voltis HTTP request from a Bun Request
     */
    public static fromBunRequest(bunRequest: Request): HttpRequest
    {
        const method = bunRequest.method.toUpperCase();

        if (!isHttpMethod(method))
        {
            throw new Error(`Unsupported HTTP method: ${method}`);
        }

        const url = new URL(bunRequest.url);
        const headers = bunRequest.headers;
        const body = new HttpRequestBody(bunRequest);

        return new HttpRequest(method, url, headers, body);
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
        return this.requestUrl;
    }

    /**
     * Get the URL pathname
     */
    public get path(): string
    {
        return this.requestUrl.pathname;
    }

    /**
     * Get the query parameters
     */
    public get query(): URLSearchParams
    {
        return this.requestUrl.searchParams;
    }

    /**
     * Get the request headers
     */
    public get headers(): Headers
    {
        return this.requestHeaders;
    }

    /**
     * Check whether the request includes a body.
     */
    public get hasBody(): boolean
    {
        return this.bodyInstance.hasBody;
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
     * Check if this is a POST request
     */
    public isPost(): boolean
    {
        return this.requestMethod === HttpMethod.POST;
    }

    /**
     * Get a query parameter value
     */
    public queryParam(name: string): string | null
    {
        return this.requestUrl.searchParams.get(name);
    }

    /**
     * Get all values for a query parameter
     */
    public queryParamAll(name: string): string[]
    {
        return this.requestUrl.searchParams.getAll(name);
    }
}
