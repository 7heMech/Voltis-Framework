/**
 * The optional `requestId` block of `config/http.ts`, read as
 * `http.requestId.*`. It is a type home, not a new config file: it nests
 * under the already-required `config/http.ts`, as the `cookies` and
 * `securityHeaders` blocks do. Surfaced on the public `HttpConfigShape`
 * as the optional `requestId` key.
 *
 * It decides whether a request has an id and where the id is shown to
 * the client. Whether log records carry the id is the logger's own
 * setting, `logging.processors.requestId`: the two are kept apart because
 * that setting also writes a queue job's id on the job's records, which
 * no HTTP setting should switch.
 *
 * Every key is a boolean, and an absent key takes its default. A value
 * that is not a boolean, or a key this block does not have, fails the
 * boot with `InvalidRequestIdConfigError`.
 */
export type HttpRequestIdConfigShape = {
    /**
     * Whether the server gives each request an id: a random UUID, read as
     * `request.id` and `context.requestId`. Default `true`.
     *
     * `false` leaves a request with no id, so the two settings below show
     * nothing and no log record of a request carries one.
     */
    readonly enabled?: boolean;

    /**
     * Whether every response carries the id as its `X-Request-Id` header.
     * Default `true`. A value the application set on the response itself
     * is always left alone.
     */
    readonly responseHeader?: boolean;

    /**
     * Whether an error response shows the id to the client: on the HTML
     * error page, the built-in one and a view of the application's own
     * (`ErrorViewProps.requestId`), and as `requestId` in the JSON error
     * body. Default `true`.
     */
    readonly errorResponses?: boolean;
};
