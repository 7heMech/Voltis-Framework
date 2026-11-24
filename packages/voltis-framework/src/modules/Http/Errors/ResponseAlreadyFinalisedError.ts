/**
 * Thrown by `context.onResponseFinalised()` when it is called after the
 * kernel has finalised the request's response: the listener could never
 * be called, so the registration is refused rather than dropped. The
 * usual cause is registering from work that outlives the handler, such
 * as a streamed response's producer; register from middleware or from
 * the handler itself.
 *
 * This is a programmer error, not an HTTP-status response, so it extends
 * `Error` directly rather than `HttpException`.
 */
export class ResponseAlreadyFinalisedError extends Error
{
    public static readonly displayName: string = "ResponseAlreadyFinalisedError";

    public readonly code = "http-response-already-finalised" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "context.onResponseFinalised() was called after this request's response had been finalised, so the " +
            "listener could never be called. Register it from middleware or from the handler, before the response " +
            "is returned.",
            options as ErrorOptions | undefined
        );
        this.name = "ResponseAlreadyFinalisedError";
    }
}
