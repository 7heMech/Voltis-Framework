/**
 * What an error view is given: exactly what the framework's built-in
 * error page shows, and nothing more. The message is the one the
 * built-in page prints, so for a failure the client must learn nothing
 * about, a `500` say, it is the generic one and never the error's own.
 */
export type ErrorViewProps = {
    /** The response's status, from 400 to 599. */
    readonly status: number;

    /**
     * What went wrong, in a few words and without the status: `Not Found`
     * for a `404`, `Internal Server Error` for a `500`, or the message of
     * the exception that was thrown when the client may see it.
     */
    readonly message: string;

    /**
     * The validation messages of each field, for a failed validation.
     * Empty for every other error.
     */
    readonly fieldErrors: Readonly<Record<string, readonly string[]>>;

    /**
     * The request's id, which the response also carries as its
     * `X-Request-Id` header and the request's log records carry as
     * `requestId`: what a visitor can quote so the failure can be found
     * in the logs. `null` when the request has no id
     * (`http.requestId.enabled` off) or error responses do not show it
     * (`http.requestId.errorResponses` off).
     */
    readonly requestId: string | null;
};
