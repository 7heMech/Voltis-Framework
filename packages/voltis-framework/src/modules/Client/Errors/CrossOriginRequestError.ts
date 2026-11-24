import { ClientError } from "./ClientError";

/**
 * Thrown, before anything is sent, when a request names an address
 * that is not on the page's own origin. The client sends the session's
 * cookie and its CSRF token with a request, and neither may reach
 * another site, so it takes paths of the application it was loaded
 * from and nothing else. A request to another service is made with
 * `fetch()`.
 */
export class CrossOriginRequestError extends ClientError
{
    public static override readonly displayName: string = "CrossOriginRequestError";

    public readonly code = "client-cross-origin-request" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "VoltisClient sends requests to the application the page was loaded from, and was given an address "
            + "on another origin. Pass a path of this application, such as \"/data/events\". To call another "
            + "service use fetch(), which sends it neither the session's cookie nor the CSRF token.",
            options
        );
        this.name = "CrossOriginRequestError";
    }
}
