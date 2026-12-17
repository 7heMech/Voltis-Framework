import { ContentTypeHeader } from "#voltis/modules/Http/Headers/ContentTypeHeader";
import { MalformedBodyException } from "#voltis/modules/Http/Exceptions/MalformedBodyException";
import { PayloadTooLargeException } from "#voltis/modules/Http/Exceptions/PayloadTooLargeException";
import { UnsupportedMediaTypeException } from "#voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
import type { InputTransformRunner } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
import type { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { RequestBodyStream } from "#voltis/modules/Http/Streaming/RequestBodyStream";
import { RequestBodyAlreadyBufferedError } from "#voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyBufferedError";
import { RequestBodyAlreadyStreamedError } from "#voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyStreamedError";
import { TransportCeilingRejection } from "#voltis/modules/Http/TransportCeilingRejection";
import { XmlBodyParser } from "#voltis/modules/Http/Xml/XmlBodyParser";
import { InputViewFreezer } from "#voltis/modules/Http/Inputs/InputViewFreezer";
import { InputPrototypeKeyGuard } from "#voltis/modules/Http/Inputs/InputPrototypeKeyGuard";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import { RequestInputSurface } from "#voltis/modules/Http/Enums/RequestInputSurface";

interface RequestWithBytes extends Request
{
    bytes(): Promise<Uint8Array>;
}

const emptyBodyBytes = new Uint8Array(0);

// A request body arrives over the socket exactly once, so it is consumed in
// exactly one mode: "buffered" (drained into memory once and memoised — every
// buffered accessor reads the copy) or "streamed" (handed to the consumer
// chunk-by-chunk via `bodyStream()`, nothing kept). The first consuming call
// picks the mode; crossing modes afterwards throws.
type BodyConsumptionMode = "none" | "buffered" | "streamed";

/**
 * Buffered, memoised access to the underlying request body. This class
 * owns the "bytes → parsed value" contract: every parse accessor
 * (`json`, `xml`, `formData`) throws a typed
 * {@link MalformedBodyException} (HTTP 400) when a body of an accepted
 * media type cannot be parsed as the requested format — an unparseable
 * body is the client's error and must never escape as an untyped throw
 * on the default 500 path. Text-based reads (`text`, `json`, `xml`)
 * first decode the body as **strict UTF-8**: a body that is not
 * well-formed UTF-8 is rejected as {@link MalformedBodyException} (400)
 * before any format parse runs, rather than being silently repaired
 * with U+FFFD replacement characters. A leading UTF-8 BOM is valid and
 * is consumed, not rejected. The form-data path additionally enforces its
 * media-type contract up front: a missing or non-form `Content-Type` is
 * refused with {@link UnsupportedMediaTypeException} (HTTP 415) before
 * the body is read. The body-size cap fires before any parse runs and
 * throws {@link PayloadTooLargeException} (HTTP 413), as does a read Bun
 * cuts off at its transport ceiling; neither is ever downgraded to a
 * 400 "malformed" wrap. A JSON body that parses but nests deeper, or
 * holds more values, than the `http.jsonBody` limits allow is refused
 * with `MalformedInputException` (HTTP 400, through
 * `JsonBodyShapeGuard`) before anything else walks it. A JSON body that
 * parses but holds a key able to
 * change an object's prototype (an own `__proto__` key, or `constructor`
 * holding `prototype`) is refused with `UnsafeInputKeyException` (HTTP
 * 400, through `InputPrototypeKeyGuard`) before its input transforms
 * run; an XML body's parser refuses such element names itself, as a
 * malformed body. Parse rejections memoise with
 * their promise, so repeated reads of the same body rethrow
 * consistently.
 *
 * Consumption is one-shot ACROSS modes, not within them: repeated
 * buffered reads are always safe (memoisation), but once any buffered
 * read has begun, `openStream()` throws
 * {@link RequestBodyAlreadyBufferedError} — and once the streamed mode
 * has claimed the body, every buffered surface throws
 * {@link RequestBodyAlreadyStreamedError} via {@link assertNotStreamed}.
 */
export class HttpRequestBody
{
    /**
     * Strict UTF-8. `fatal` makes `decode()` throw on any byte sequence
     * that is not well-formed UTF-8 instead of silently substituting
     * U+FFFD replacement characters — a malformed body is the client's
     * error and must surface as a 400, never flow on as corrupted text
     * into handlers, validation, or storage. The default `ignoreBOM: false`
     * is kept deliberately: a leading UTF-8 BOM is itself valid UTF-8 and is
     * consumed (not left in the decoded string and not treated as malformed).
     *
     * One decoder serves every body: a `decode()` call without
     * `{ stream: true }` decodes its bytes whole and keeps nothing for the
     * next call, a failed one included.
     */
    private static readonly strictUtf8Decoder: TextDecoder = new TextDecoder("utf-8", { fatal: true });

    private readonly originalRequest: Request;
    private readonly jsonBodyShapeGuard: JsonBodyShapeGuard;
    private consumptionMode: BodyConsumptionMode;
    private maxBytes: number | null;
    // The composed input-transform runner armed by the kernel before the handler
    // runs, or null when none is armed (the default — e.g. requests constructed
    // directly in tests). When set, it is applied once in the JSON parse path so
    // both `request.json()` and the body view reflect the transformed input.
    private inputTransformRunner: InputTransformRunner | null;
    private bytesPromise: Promise<Uint8Array> | null;
    private textPromise: Promise<string> | null;
    private jsonPromise: Promise<unknown> | null;
    private xmlPromise: Promise<unknown> | null;
    private formDataPromise: Promise<FormData> | null;

    /**
     * `jsonBodyShapeGuard` holds a JSON body to the `http.jsonBody`
     * limits; the server passes the configured guard, and a body built
     * with none, as a test builds one, is held to the default limits.
     */
    public constructor(originalRequest: Request, jsonBodyShapeGuard: JsonBodyShapeGuard = JsonBodyShapeGuard.standard())
    {
        this.originalRequest = originalRequest;
        this.jsonBodyShapeGuard = jsonBodyShapeGuard;
        this.consumptionMode = "none";
        this.maxBytes = null;
        this.inputTransformRunner = null;
        this.bytesPromise = null;
        this.textPromise = null;
        this.jsonPromise = null;
        this.xmlPromise = null;
        this.formDataPromise = null;
    }

    /**
     * Arm the request-body size cap for this request. The kernel calls
     * this once the matched route's effective limit is known — before
     * middleware or handlers can read the body — so every body accessor
     * is bounded. Unarmed (the default, e.g. requests constructed
     * directly in tests), no framework-layer cap applies.
     */
    public applyMaxBytes(maxBytes: number): void
    {
        this.maxBytes = maxBytes;
    }

    /**
     * Arm the composed input-transform runner for this body. The kernel calls
     * this once, before any body read, so the parsed body is normalised exactly
     * once at the parse layer. The JSON parse path applies it directly (covering
     * `json()` and the JSON body view); the form body view reads it back via
     * {@link inputTransformRunnerOrNull} and applies it itself, so JSON is never
     * double-transformed.
     */
    public applyInputTransformRunner(runner: InputTransformRunner): void
    {
        this.inputTransformRunner = runner;
    }

    /**
     * The armed input-transform runner, or null when none is armed. Read by the
     * form body view ({@link BodyInputs.buildFormView}) so the form record is
     * transformed by the same runner the JSON path uses — without re-arming or
     * re-deriving it. Native `formData()` deliberately does NOT consult this:
     * a `FormData` cannot hold `null`, so the empty-string-to-null conversion is
     * intentionally absent there.
     */
    public inputTransformRunnerOrNull(): InputTransformRunner | null
    {
        return this.inputTransformRunner;
    }

    /**
     * Claim the body for one-shot streamed consumption and return the
     * guarded reader. The first consuming call on a request picks its
     * consumption mode: once any buffered read has begun this throws
     * {@link RequestBodyAlreadyBufferedError}, and a second stream open
     * throws {@link RequestBodyAlreadyStreamedError}. The mode flips even
     * for a bodiless request (the reader is then empty and already
     * complete) — the contract is the consumption mode, not the bytes.
     *
     * The reader is built against the kernel-armed body-size cap
     * ({@link applyMaxBytes} runs before middleware, so the cap is always
     * in place by the time a handler can call this) and the composite
     * abort broker, which the stream aborts on disconnect evidence.
     */
    public openStream(abortBroker: RequestAbortBroker): RequestBodyStream
    {
        if (this.consumptionMode === "buffered")
        {
            throw new RequestBodyAlreadyBufferedError();
        }

        if (this.consumptionMode === "streamed")
        {
            throw new RequestBodyAlreadyStreamedError("open a second body stream");
        }

        // Construct before committing the mode: the RequestBodyStream
        // constructor locks the native body (getReader()) — the real,
        // irreversible claim on the request. Flipping the mode only after
        // that has succeeded means a construction failure leaves the body
        // still readable (mode "none") rather than bricked as "streamed"
        // with no stream to read. The guards above already ran, so the
        // body is unlocked here and getReader() cannot throw — this is the
        // correct ordering kept defensively, not a live failure path.
        const bodyStream = new RequestBodyStream(this.originalRequest.body, this.maxBytes, abortBroker);

        this.consumptionMode = "streamed";

        return bodyStream;
    }

    /**
     * Guard for the buffered consumption surface: throws
     * {@link RequestBodyAlreadyStreamedError} naming the attempted
     * operation once the streamed mode has claimed the body. Public
     * because the buffered surface is wider than this class — the body
     * views (`BodyInputs.buildView`) and the validation snapshot
     * (`HttpRequest.snapshotBodyForValidation`) call it too, so the
     * one-shot contract has no bodiless bypass through those paths.
     */
    public assertNotStreamed(attemptedOperation: string): void
    {
        if (this.consumptionMode === "streamed")
        {
            throw new RequestBodyAlreadyStreamedError(attemptedOperation);
        }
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
     *
     * The parsed value is a **deep-frozen, immutable read-model** (nested objects and
     * arrays included), memoised for the request — the same frozen structure the JSON
     * `request.body.*` view reads. Mutating it throws; `structuredClone(...)` it when a
     * mutable copy is needed, or read `request.text()` for the raw, unparsed body.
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
     *
     * Like {@link json}, the parsed value is a **deep-frozen, immutable read-model**;
     * `structuredClone(...)` it for a mutable copy, or read `request.text()` for the raw body.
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
        // Guard + mode-mark here as well as in readBytes: the bodiless
        // early-return below is the one buffered path that never reaches
        // the readBytes funnel, and the one-shot contract must hold for
        // it too (a bodiless formData() read still picks the mode).
        this.assertNotStreamed("parse the request body as form data");
        this.consumptionMode = "buffered";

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
     * Buffer ordinary request bodies once so repeated helpers stay
     * lifecycle-safe — the single funnel every buffered accessor reads
     * through. Entering it claims the buffered consumption mode (and
     * refuses if the body is already streamed); `bodyStream()` is the
     * streamed alternative for large or incremental payloads.
     */
    private async readBytes(): Promise<Uint8Array>
    {
        this.assertNotStreamed("read the request body through a buffered accessor");
        this.consumptionMode = "buffered";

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

        const bodyBytes = await this.readNativeBody();

        this.assertWithinBodyLimit(bodyBytes.byteLength);

        return bodyBytes;
    }

    /**
     * Drain the native body into memory. A body Bun cuts off at the
     * transport ceiling rejects the read — Bun has already answered the
     * client with its own terse 413 — so that rejection unwinds as the
     * framework's 413 rather than an unhandled 500. Every other failure
     * (a disconnect's `AbortError` included) propagates untouched for the
     * kernel to classify.
     */
    private async readNativeBody(): Promise<Uint8Array>
    {
        try
        {
            return this.hasBytesReader(this.originalRequest)
                ? await this.originalRequest.bytes()
                : new Uint8Array(await this.originalRequest.arrayBuffer());
        }
        catch (readFailure)
        {
            if (TransportCeilingRejection.matches(readFailure))
            {
                throw TransportCeilingRejection.toPayloadTooLarge(readFailure);
            }

            throw readFailure;
        }
    }

    /**
     * The body-read layer of the request-body size enforcement. Every
     * accessor funnels through `loadBytes`, so this fires before any
     * `JSON.parse`, XML parse, form-data decode, or schema validation —
     * and unlike the kernel's `Content-Length` pre-check it sees the
     * ACTUAL byte count, catching bodies whose declared length was
     * absent (chunked) or untruthful. The rejection memoises with the
     * bytes promise, so every later read of the same body rethrows
     * consistently.
     */
    private assertWithinBodyLimit(actualByteCount: number): void
    {
        if (this.maxBytes === null || actualByteCount <= this.maxBytes)
        {
            return;
        }

        throw new PayloadTooLargeException(
            `The request body of ${actualByteCount} bytes exceeds the ` +
            `${this.maxBytes}-byte limit for this route.`
        );
    }

    /**
     * The single text-decode funnel for `text()`, `json()`, and `xml()`.
     * The body read stays outside the try so the size cap's
     * PayloadTooLargeException propagates untouched; only a strict-UTF-8
     * decode failure is wrapped as malformed-body (400), with the decoder's
     * TypeError preserved on `cause` for diagnostics. Form data (both
     * multipart and URL-encoded) decodes via the runtime's form parser,
     * never through here — and multipart parts may legitimately carry
     * non-UTF-8 binary.
     */
    private async decodeText(): Promise<string>
    {
        const bodyBytes = await this.readBytes();

        try
        {
            return HttpRequestBody.strictUtf8Decoder.decode(bodyBytes);
        }
        catch (error)
        {
            throw new MalformedBodyException("The request body is not valid UTF-8.", { cause: error });
        }
    }

    /**
     * The body-text read happens outside the try so the size cap's
     * PayloadTooLargeException propagates untouched — only `JSON.parse`
     * failures are wrapped as malformed-body (400), with the original
     * SyntaxError preserved on `cause` for diagnostics.
     */
    private async parseJson(): Promise<unknown>
    {
        const bodyText = await this.text();

        if (bodyText.length === 0)
        {
            throw new MalformedBodyException("Cannot parse request body as JSON because the body is empty.");
        }

        let parsed: unknown;

        try
        {
            parsed = JSON.parse(bodyText) as unknown;
        }
        catch (error)
        {
            throw new MalformedBodyException("The request body is not valid JSON.", { cause: error });
        }

        // Refuse a body nested too deeply, or holding too many values, before
        // anything else walks it: every walk after this one, the prototype-key
        // check, the input transforms and the freeze, costs time that grows with
        // the body's shape, not its size in bytes.
        this.jsonBodyShapeGuard.refuseOversizedShape(parsed);

        // Refuse a key that would change an object's prototype once the body is
        // merged into another object (an own `__proto__` key, or `constructor`
        // holding `prototype`), before an input transform, `request.json()`, the
        // body view or validation can see it. It runs on what `JSON.parse` built,
        // the input as the client sent it, and not on what an input transform
        // returns, since a transform is the application's own code.
        InputPrototypeKeyGuard.refuseDangerousKeys(parsed, RequestInputSurface.Body);

        // Apply the composed input transforms once, here, before the result is
        // memoised — so `request.json()` and the JSON body view (which copies
        // from this same parsed object) both see the transformed value and JSON
        // is never transformed twice. The runner's RETURN value (not `parsed`) is
        // what is frozen and memoised, so a non-mutating transform that returns a
        // brand-new reference is honoured just as much as the built-ins that mutate
        // `parsed` in place — do NOT "tidy" this to `runner(parsed); return parsed`,
        // which would silently drop a non-mutating runner's output. A transform
        // failure is a programmer error in the transform, not a malformed body, so it
        // is deliberately NOT wrapped as a 400 — it propagates to the kernel's
        // exception pipeline.
        const transformed = this.inputTransformRunner !== null
            ? this.inputTransformRunner(parsed)
            : parsed;

        // Deep-freeze the transformed result before memoising. `request.json()` and the
        // JSON body view share these nested references, so a single freeze makes both an
        // immutable read-model — mutating a nested value can no longer silently corrupt
        // what a later read in the same request observes. The freeze runs AFTER the
        // transform so the mutating built-ins still apply; raw mutable access stays on
        // `text()` / `bytes()`, and `structuredClone(...)` yields a mutable copy.
        return InputViewFreezer.freeze(transformed);
    }

    /**
     * Mirrors {@link parseJson}: the text read stays outside the try,
     * and every {@link XmlBodyParser} rejection (malformed document,
     * DOCTYPE guard, depth / entity overruns) wraps as malformed-body
     * (400) with the parser's specific reason preserved on `cause`.
     */
    private async parseXml(): Promise<unknown>
    {
        const bodyText = await this.text();

        if (bodyText.length === 0)
        {
            throw new MalformedBodyException("Cannot parse request body as XML because the body is empty.");
        }

        let parsed: unknown;

        try
        {
            parsed = XmlBodyParser.parse(bodyText);
        }
        catch (error)
        {
            throw new MalformedBodyException("The request body is not valid XML.", { cause: error });
        }

        // Deep-freeze the parsed document before memoising, so `request.xml()` is an
        // immutable read-model like `json()` and the form/query views. XML has no
        // input-transform hook, so there is nothing to apply before the freeze; raw
        // mutable access stays on `text()` / `bytes()`.
        return InputViewFreezer.freeze(parsed);
    }

    private async parseFormData(): Promise<FormData>
    {
        const contentType = this.requireFormContentType();
        const bodyBytes = await this.readBytes();
        const stream = this.createBodyStream(bodyBytes);

        if (contentType.mediaType === "application/x-www-form-urlencoded")
        {
            return await this.decodeFormData(stream);
        }

        return await this.decodeFormData(stream, contentType.boundary);
    }

    /**
     * The form-data media-type dispatch, run BEFORE the body is read: a
     * request that does not declare a parseable form type is refused as
     * 415 without buffering a single byte, so the body-size cap can
     * never fire first on a wrong-type request. Form parsing cannot be
     * lenient about a missing `Content-Type` the way the JSON and XML
     * paths are — multipart needs the boundary parameter and urlencoded
     * cannot be sniffed safely — so "missing" is refused as 415 too. A
     * missing or empty multipart boundary is a broken request of the
     * RIGHT type and stays {@link MalformedBodyException} (400).
     */
    private requireFormContentType(): ContentTypeHeader
    {
        const rawContentType = this.originalRequest.headers.get("Content-Type");

        if (rawContentType === null)
        {
            throw new UnsupportedMediaTypeException(
                null,
                'Cannot parse request body as form data because the Content-Type header is missing. Declare "multipart/form-data" or "application/x-www-form-urlencoded".'
            );
        }

        const contentType = ContentTypeHeader.parse(rawContentType);

        if (contentType.mediaType === "application/x-www-form-urlencoded")
        {
            return contentType;
        }

        if (contentType.mediaType === "multipart/form-data")
        {
            if (contentType.boundary === undefined || contentType.boundary.length === 0)
            {
                throw new MalformedBodyException("Cannot parse request body as multipart form data because the boundary parameter is missing or invalid.");
            }

            return contentType;
        }

        throw new UnsupportedMediaTypeException(
            contentType.mediaType,
            `Cannot parse request body as form data because Content-Type "${contentType.mediaType}" is unsupported. Use "multipart/form-data" or "application/x-www-form-urlencoded".`
        );
    }

    /**
     * Run the runtime's form decoder over the buffered body, wrapping
     * a decode rejection (e.g. malformed multipart syntax) as
     * malformed-body (400) with the decoder's reason on `cause`.
     */
    private async decodeFormData(stream: ReadableStream<Uint8Array>, boundary?: string): Promise<FormData>
    {
        try
        {
            return boundary === undefined
                ? await Bun.readableStreamToFormData(stream)
                : await Bun.readableStreamToFormData(stream, boundary);
        }
        catch (error)
        {
            throw new MalformedBodyException("The request body is not valid form data.", { cause: error });
        }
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
