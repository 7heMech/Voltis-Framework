/**
 * Thrown by `response.view()` when the response was built with no view
 * renderer behind it: a kernel run without the View module, or a response
 * a test built by hand.
 *
 * A wiring mistake, not an HTTP-status response, so it extends `Error`
 * directly: the default handler logs it in full and answers with a
 * generic 500.
 */
export class ViewRenderingUnavailableError extends Error
{
    public static readonly displayName: string = "ViewRenderingUnavailableError";

    public readonly code = "http-view-rendering-unavailable" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "response.view() is unavailable because this response was built with no view renderer: the app runs " +
            "without the View module, or the response was built by hand. In a test, build the Context with a view renderer.",
            options as ErrorOptions | undefined
        );
        this.name = "ViewRenderingUnavailableError";
    }
}
