/**
 * Checks that a piece of text is the origin of a development server and
 * nothing more: `http://` or `https://`, a host and an optional port, as
 * in `http://localhost:5173`.
 *
 * The origin is written into a page's tags and into its content security
 * policy, so text that holds a path, a query, a space or anything else
 * after the port is refused, whoever wrote it, and so is port 0, which
 * no server listens on.
 */
export class FrontEndDevelopmentServerOrigin
{
    public static readonly displayName: string = "FrontEndDevelopmentServerOrigin";

    // Far longer than a scheme, a host name and a port can be together.
    private static readonly MAXIMUM_LENGTH: number = 512;

    /**
     * Why `candidate` is not an origin, as the end of a sentence that
     * starts with what was read, or `null` when it is one.
     *
     * Text is accepted only when it equals its own origin exactly, and
     * every way out of this method after that test is a refusal, so a
     * candidate no check here names is still refused. Each refusal
     * states only what its own condition tested.
     */
    public static problemWith(candidate: string): string | null
    {
        if (candidate === "")
        {
            return "is empty";
        }

        if (candidate.length > FrontEndDevelopmentServerOrigin.MAXIMUM_LENGTH)
        {
            return "is longer than a server's address can be";
        }

        if (URL.canParse(candidate) === false)
        {
            return "is not a URL";
        }

        const url = new URL(candidate);

        if (url.protocol !== "http:" && url.protocol !== "https:")
        {
            return "does not start with http:// or https://";
        }

        // Port 0 asks the operating system for any free port when a
        // server starts listening, so it is never the port a server is
        // listening on, and a page pointed at it loads nothing.
        if (url.port === "0")
        {
            return "names port 0, which asks for any free port and is never the port a server listens on";
        }

        // A URL's origin is its scheme, host and port in their plain
        // form, so text equal to its own origin holds nothing else: no
        // path, no query, no user name, and no character a browser
        // would rewrite.
        if (candidate === url.origin)
        {
            return null;
        }

        if (url.username !== "" || url.password !== "")
        {
            return "holds a user name or a password";
        }

        if (url.pathname !== "/")
        {
            return "holds a path after the port";
        }

        if (url.search !== "" || url.hash !== "")
        {
            return "holds a query or a fragment";
        }

        // Every candidate that reaches this line failed the test above,
        // so it is not written as its origin, whatever else it holds:
        // the same address in capitals, with a closing "/" or a lone "?",
        // or naming the port its scheme already implies. The origin is
        // safe to show, since it is made of the characters a scheme, a
        // host and a port can hold and no others.
        return `is not written exactly as its origin, ${url.origin}`;
    }
}
