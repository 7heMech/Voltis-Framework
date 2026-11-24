import { ClientError } from "./ClientError";

/**
 * Thrown when the server answered a request with a redirect. The
 * client does not follow one: a followed redirect carries the request's
 * headers with it, the CSRF token among them, and a redirect can lead
 * to another site. A route that answers the client with JSON has no
 * reason to redirect, so this most often names a path written with a
 * closing `/`, which the router redirects to the path without it.
 */
export class RedirectedRequestError extends ClientError
{
    public static override readonly displayName: string = "RedirectedRequestError";

    public readonly code = "client-request-redirected" as const;
    public readonly method: string;
    public readonly path: string;

    public constructor(method: string, path: string, options?: { cause?: unknown })
    {
        super(
            `The server answered ${method} ${path} with a redirect, which VoltisClient does not follow, so that `
            + "the CSRF token is never passed on to another address. Request the address the redirect leads to; "
            + "a path that ends in \"/\" is redirected to the path without it.",
            options
        );
        this.name = "RedirectedRequestError";
        this.method = method;
        this.path = path;
    }
}
