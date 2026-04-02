import { HttpMethod, isHttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";

export class HttpRequest
{
    private readonly requestMethod: HttpMethod;
    private readonly requestUrl: URL;
    private readonly requestHeaders: Headers;
    private readonly originalRequest: Request;

    private constructor(
        method: HttpMethod,
        url: URL,
        headers: Headers,
        originalRequest: Request
    )
    {
        this.requestMethod = method;
        this.requestUrl = url;
        this.requestHeaders = headers;
        this.originalRequest = originalRequest;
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

        return new HttpRequest(method, url, headers, bunRequest);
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
    public async json<ResponseType = unknown>(): Promise<ResponseType>
    {
        return await this.originalRequest.json() as ResponseType;
    }

    /**
     * Get the request body as text
     */
    public async text(): Promise<string>
    {
        return await this.originalRequest.text();
    }

    /**
     * Get the request body as FormData
     */
    public async formData(): Promise<FormData>
    {
        return await this.originalRequest.formData();
    }

    /**
     * Get the request body as ArrayBuffer
     */
    public async arrayBuffer(): Promise<ArrayBuffer>
    {
        return await this.originalRequest.arrayBuffer();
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
