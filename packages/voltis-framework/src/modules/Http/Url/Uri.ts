import type { RouteParameterMap } from "#voltis/modules/Http/Routing/Types/RouteParameterMap";

/**
 * An immutable, fluent URI value object. Every `with*` method returns a NEW
 * `Uri`, leaving the receiver untouched, so a URI can be threaded and adapted
 * without surprise mutation.
 *
 *     const uri = Uri.of("https://example.com/path")
 *         .withScheme("http")
 *         .withHost("test.com")
 *         .withPort(8000)
 *         .withQuery({ page: 2 })
 *         .withFragment("section-1");
 *
 * Obtain route-aware instances from {@link UrlGenerator} (`routeUri`,
 * `signedRouteUri`, `toUri`, `actionUri`) or the current request via
 * `request.uri()`; use {@link Uri.of} for an arbitrary URI string.
 *
 * Backed by the platform `URL` for parsing and serialisation; the wrapper exists
 * to add immutability and a focused, framework-consistent surface.
 */
export class Uri
{
    private readonly url: URL;

    private constructor(url: URL)
    {
        this.url = url;
    }

    public static of(value: string): Uri
    {
        return new Uri(new URL(value));
    }

    public get scheme(): string
    {
        return this.url.protocol.replace(/:$/, "");
    }

    public get host(): string
    {
        return this.url.hostname;
    }

    public get port(): number | null
    {
        return this.url.port === "" ? null : Number(this.url.port);
    }

    public get path(): string
    {
        return this.url.pathname;
    }

    public get query(): string
    {
        return this.url.search.replace(/^\?/, "");
    }

    public get fragment(): string
    {
        return this.url.hash.replace(/^#/, "");
    }

    public withScheme(scheme: string): Uri
    {
        return this.mutate((url) => { url.protocol = scheme; });
    }

    public withHost(host: string): Uri
    {
        return this.mutate((url) => { url.hostname = host; });
    }

    public withPort(port: number | null): Uri
    {
        return this.mutate((url) => { url.port = port === null ? "" : String(port); });
    }

    public withPath(path: string): Uri
    {
        return this.mutate((url) => { url.pathname = path; });
    }

    /**
     * Merge query parameters over any already present (a passed key replaces an
     * existing one). Use {@link withoutQuery} first to replace the query wholesale.
     */
    public withQuery(parameters: RouteParameterMap): Uri
    {
        return this.mutate((url) => {

            for (const key of Object.keys(parameters))
            {
                url.searchParams.set(key, String(parameters[key]));
            }
        });
    }

    public withoutQuery(): Uri
    {
        return this.mutate((url) => { url.search = ""; });
    }

    public withFragment(fragment: string): Uri
    {
        return this.mutate((url) => { url.hash = fragment; });
    }

    public toString(): string
    {
        return this.url.toString();
    }

    private mutate(applyChange: (url: URL) => void): Uri
    {
        const nextUrl = new URL(this.url.toString());
        applyChange(nextUrl);
        return new Uri(nextUrl);
    }
}
