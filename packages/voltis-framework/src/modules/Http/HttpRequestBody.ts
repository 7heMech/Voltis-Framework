import { ContentTypeHeader } from "@voltis/modules/Http/Headers/ContentTypeHeader";
import { XmlBodyParser } from "@voltis/modules/Http/Xml/XmlBodyParser";

interface RequestWithBytes extends Request
{
    bytes(): Promise<Uint8Array>;
}

const emptyBodyBytes = new Uint8Array(0);

export class HttpRequestBody
{
    private readonly originalRequest: Request;
    private readonly textDecoder: TextDecoder;
    private bytesPromise: Promise<Uint8Array> | null;
    private textPromise: Promise<string> | null;
    private jsonPromise: Promise<unknown> | null;
    private xmlPromise: Promise<unknown> | null;
    private formDataPromise: Promise<FormData> | null;

    public constructor(originalRequest: Request)
    {
        this.originalRequest = originalRequest;
        this.textDecoder = new TextDecoder();
        this.bytesPromise = null;
        this.textPromise = null;
        this.jsonPromise = null;
        this.xmlPromise = null;
        this.formDataPromise = null;
    }

    /**
     * Check whether the request includes a body stream.
     */
    public get hasBody(): boolean
    {
        return this.originalRequest.body !== null;
    }

    /**
     * Get the request body as bytes.
     */
    public async bytes(): Promise<Uint8Array>
    {
        return await this.copyBytes();
    }

    /**
     * Get the request body as an ArrayBuffer.
     */
    public async arrayBuffer(): Promise<ArrayBuffer>
    {
        const bodyBytes = await this.readBytes();

        return bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength) as ArrayBuffer;
    }

    /**
     * Get the request body as text.
     */
    public async text(): Promise<string>
    {
        if (this.textPromise !== null)
        {
            return await this.textPromise;
        }

        this.textPromise = this.decodeText();

        return await this.textPromise;
    }

    /**
     * Get the request body as JSON.
     */
    public async json<JsonType = unknown>(): Promise<JsonType>
    {
        if (this.jsonPromise !== null)
        {
            return await this.jsonPromise as JsonType;
        }

        this.jsonPromise = this.parseJson();

        return await this.jsonPromise as JsonType;
    }

    /**
     * Get the request body parsed as XML, through the security-hardened
     * {@link XmlBodyParser}. Memoised like {@link json}, so repeated reads
     * reuse the single parsed result and the body stream is read once.
     */
    public async xml<XmlType = unknown>(): Promise<XmlType>
    {
        if (this.xmlPromise !== null)
        {
            return await this.xmlPromise as XmlType;
        }

        this.xmlPromise = this.parseXml();

        return await this.xmlPromise as XmlType;
    }

    /**
     * Get the request body as FormData.
     */
    public async formData(): Promise<FormData>
    {
        if (!this.hasBody)
        {
            return new FormData();
        }

        if (this.formDataPromise !== null)
        {
            return await this.formDataPromise;
        }

        this.formDataPromise = this.parseFormData();

        return await this.formDataPromise;
    }

    /**
     * Buffer ordinary request bodies once so repeated helpers stay lifecycle-safe.
     * A dedicated streaming path can be added later for large uploads.
     */
    private async readBytes(): Promise<Uint8Array>
    {
        if (this.bytesPromise !== null)
        {
            return await this.bytesPromise;
        }

        this.bytesPromise = this.loadBytes();

        return await this.bytesPromise;
    }

    private async loadBytes(): Promise<Uint8Array>
    {
        if (!this.hasBody)
        {
            return emptyBodyBytes;
        }

        if (this.hasBytesReader(this.originalRequest))
        {
            return await this.originalRequest.bytes();
        }

        const arrayBuffer = await this.originalRequest.arrayBuffer();

        return new Uint8Array(arrayBuffer);
    }

    private async decodeText(): Promise<string>
    {
        const bodyBytes = await this.readBytes();

        return this.textDecoder.decode(bodyBytes);
    }

    private async parseJson(): Promise<unknown>
    {
        const bodyText = await this.text();

        if (bodyText.length === 0)
        {
            throw new Error("Cannot parse request body as JSON because the body is empty.");
        }

        return JSON.parse(bodyText) as unknown;
    }

    private async parseXml(): Promise<unknown>
    {
        const bodyText = await this.text();

        if (bodyText.length === 0)
        {
            throw new Error("Cannot parse request body as XML because the body is empty.");
        }

        return XmlBodyParser.parse(bodyText);
    }

    private async parseFormData(): Promise<FormData>
    {
        const rawContentType = this.originalRequest.headers.get("Content-Type");

        if (rawContentType === null)
        {
            throw new Error("Cannot parse request body as form data because the Content-Type header is missing.");
        }

        const contentType = ContentTypeHeader.parse(rawContentType);
        const bodyBytes = await this.readBytes();
        const stream = this.createBodyStream(bodyBytes);

        if (contentType.mediaType === "application/x-www-form-urlencoded")
        {
            return await Bun.readableStreamToFormData(stream);
        }

        if (contentType.mediaType === "multipart/form-data")
        {
            if (contentType.boundary === undefined || contentType.boundary.length === 0)
            {
                throw new Error("Cannot parse request body as multipart form data because the boundary parameter is missing or invalid.");
            }

            return await Bun.readableStreamToFormData(stream, contentType.boundary);
        }

        throw new Error(`Cannot parse request body as form data because Content-Type "${contentType.mediaType}" is unsupported. Use "multipart/form-data" or "application/x-www-form-urlencoded".`);
    }

    private createBodyStream(bodyBytes: Uint8Array): ReadableStream<Uint8Array>
    {
        return new ReadableStream({
            start: function(controller)
            {
                controller.enqueue(bodyBytes);
                controller.close();
            }
        });
    }

    private async copyBytes(): Promise<Uint8Array>
    {
        const bodyBytes = await this.readBytes();

        return bodyBytes.slice();
    }

    private hasBytesReader(request: Request): request is RequestWithBytes
    {
        return "bytes" in request && typeof request.bytes === "function";
    }
}
