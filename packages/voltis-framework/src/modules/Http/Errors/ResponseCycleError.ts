/**
 * Thrown by `response.json()` when the value refers back to itself: an
 * object that, through its properties, contains itself has no JSON
 * form.
 *
 * The usual cause is loaded objects returned as they are: related
 * objects that point at each other, such as a post whose author's posts
 * include that post, form a cycle. A resource's `toJson` builds a fresh
 * plain object from the fields it names, so its output has no cycle,
 * which is why the message points there.
 *
 * `path` names the property that closes the cycle and `referencedPath`
 * the enclosing value it refers back to, both in JSONPath form
 * (`$.posts[0].author`). Property names can themselves be data, so they
 * are capped and escaped; values never appear. The `JSON.stringify`
 * failure is kept as `cause`.
 *
 * This is a programmer error, not an HTTP-status response, so it
 * extends `Error` directly rather than `HttpException`: the default
 * handler logs it in full and answers with a generic 500.
 */
export class ResponseCycleError extends Error
{
    public static readonly displayName: string = "ResponseCycleError";

    public readonly code = "http-response-cycle" as const;

    public readonly path: string;

    public readonly referencedPath: string;

    public constructor(path: string, referencedPath: string, cause: unknown)
    {
        super(
            `response.json() was given a value with a cycle: ${path} refers back to ${referencedPath}, ` +
            "which contains it, so the value has no JSON form. Shape the response with a Resource " +
            "(voltis/http), which builds fresh plain objects, instead of returning loaded objects as they are.",
            { cause }
        );
        this.name = "ResponseCycleError";
        this.path = path;
        this.referencedPath = referencedPath;
    }
}
