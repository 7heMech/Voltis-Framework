/**
 * The id the server gives each request it hands to the HTTP kernel
 * (`request.id`): a random UUID, new for every request. The kernel
 * sends it back as the `X-Request-Id` response header and has the
 * logger write it on every record logged while the request is handled,
 * so a response a visitor reports can be matched to its log records.
 *
 * `http.requestIds` turns the ids off: a request then has none, its
 * response carries no header, and its log records carry no id.
 */
export class RequestIdentifier
{
    /** Whether requests are given an id when `http.requestIds` is not set. */
    public static readonly ASSIGNED_BY_DEFAULT: boolean = true;

    /** The response header the kernel sends a request's id in. */
    public static readonly RESPONSE_HEADER: string = "X-Request-Id";

    public static generate(): string
    {
        return crypto.randomUUID();
    }
}
