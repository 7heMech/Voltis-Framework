import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";

/**
 * Recognises Bun's transport-ceiling rejection — the error a request-body
 * read rejects with once the body crosses `Bun.serve`'s
 * `maxRequestBodySize` — and turns it into the framework's 413. Bun has
 * already answered the client with its own terse 413 by then (verified
 * on 1.4.2), so the exception serves the request's own unwind: the
 * kernel treats it as the client error it is, where the raw runtime
 * error would take the unhandled-500 path and log at error level.
 *
 * Both read modes share it — buffered (`HttpRequestBody`) and streamed
 * (`RequestBodyStream`) — so the two can never disagree on the match.
 */
export class TransportCeilingRejection
{
    // A fragment of Bun's own runtime message ("Request body exceeded
    // maxRequestBodySize", verified on 1.4.2) — a string Bun controls, so
    // the match is minification-safe on the framework side.
    private static readonly RUNTIME_MESSAGE_FRAGMENT: string = "maxRequestBodySize";

    /**
     * Whether a failed body read is Bun's transport-ceiling rejection
     * rather than any other failure (a client disconnect, a malformed
     * chunked frame) — those keep their own classification.
     */
    public static matches(readFailure: unknown): boolean
    {
        return readFailure instanceof Error
            && readFailure.message.includes(TransportCeilingRejection.RUNTIME_MESSAGE_FRAGMENT);
    }

    /**
     * The framework's 413 for a read Bun cut off at the ceiling, carrying
     * the runtime's own error as `cause` so nothing is lost to the mapping.
     */
    public static toPayloadTooLarge(readFailure: unknown): PayloadTooLargeException
    {
        return new PayloadTooLargeException(
            "The request body exceeded the server-wide transport ceiling (Bun's maxRequestBodySize).",
            { cause: readFailure, clientMessage: "The request body is larger than this server accepts." }
        );
    }
}
