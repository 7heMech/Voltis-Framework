import type { Context } from "@voltis/modules/Http/Context";
import { CacheControlDirectives } from "@voltis/modules/Http/Headers/CacheControlDirectives";
import type { CacheDirective } from "@voltis/modules/Http/Headers/Types/CacheDirective";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * Decides, as a response is finalised, what its cache headers let a
 * cache do. Two rules:
 *
 * - **Private by default.** A response that sets no `Cache-Control`
 *   leaves with `private, no-cache`, so only application code that names
 *   a response public makes it storable by a shared cache (a CDN, a
 *   proxy).
 * - **A response for one visitor stays private.** A response that sets
 *   a cookie, or that was marked with `forbidSharedCaching()` (reading
 *   the session, sending the session's CSRF token and loading the
 *   signed-in user each mark it), can never be stored by a shared cache,
 *   whatever cache headers it carries: a shared cache that stored it
 *   would hand one visitor's cookie or data to the next. Its
 *   `Cache-Control` is narrowed to a private one, and every header a CDN
 *   reads in place of `Cache-Control` is removed.
 *
 * The guard is the last writer of the cache headers: the kernel runs it
 * after the cookies are flushed, and nothing after it touches them.
 */
export class CacheHeaderGuard
{
    public static readonly displayName: string = "CacheHeaderGuard";

    /** What a response with no `Cache-Control` of its own leaves with. */
    public static readonly PRIVATE_BY_DEFAULT: string = "private, no-cache";

    /** What replaces a `Cache-Control` value that cannot be read. */
    public static readonly PRIVATE_AND_NEVER_STORED: string = "private, no-store";

    /**
     * Headers a CDN follows in place of `Cache-Control`, by their own names.
     * Every `CDN-Cache-Control` header, and each vendor's form of it, is
     * matched by its suffix instead.
     */
    private static readonly SHARED_CACHE_HEADER_NAMES: readonly string[] = [
        "surrogate-control",
        "edge-control",
        "x-accel-expires",
    ];

    private static readonly SHARED_CACHE_HEADER_SUFFIX: string = "-cache-control";

    /** Directives whose removal means application code declared the response shareable. */
    private static readonly DIRECTIVES_DECLARING_SHARED_CACHING: readonly string[] = ["public", "s-maxage"];

    /** The route each request matched, for the warning. A request with none matched no route. */
    private readonly routeLabels: WeakMap<Context, string> = new WeakMap();

    /** Bounded by the number of routes: each is warned about once. */
    private readonly warnedRouteLabels: Set<string> = new Set();

    public constructor()
    {
    }

    /** Records the route a request matched, so a warning can name it. */
    public noteMatchedRoute(context: Context, method: string, pathPattern: string): void
    {
        this.routeLabels.set(context, `${method} ${pathPattern}`);
    }

    public apply(context: Context, response: HttpResponse): void
    {
        const headers = response.headers;
        const mustStayPrivate = response.isSharedCachingForbidden || headers.has("Set-Cookie");

        if (mustStayPrivate === false)
        {
            if (headers.has("Cache-Control") === false)
            {
                headers.set("Cache-Control", CacheHeaderGuard.PRIVATE_BY_DEFAULT);
            }

            return;
        }

        const removedHeaderNames = CacheHeaderGuard.removeSharedCacheHeaders(headers);
        const removedDirectiveNames = CacheHeaderGuard.narrowCacheControl(headers);

        if (removedHeaderNames.length > 0 || removedDirectiveNames.length > 0)
        {
            this.warnOncePerRoute(context, removedHeaderNames, removedDirectiveNames);
        }
    }

    /** Removes every header a CDN reads in place of `Cache-Control`, and answers their names. */
    private static removeSharedCacheHeaders(headers: Headers): readonly string[]
    {
        const sharedCacheHeaderNames = [...headers.keys()].filter((headerName) =>
        {
            const lowerCaseName = headerName.toLowerCase();

            return lowerCaseName.endsWith(CacheHeaderGuard.SHARED_CACHE_HEADER_SUFFIX)
                || CacheHeaderGuard.SHARED_CACHE_HEADER_NAMES.includes(lowerCaseName);
        });

        for (const headerName of sharedCacheHeaderNames)
        {
            headers.delete(headerName);
        }

        return sharedCacheHeaderNames;
    }

    /**
     * Makes `Cache-Control` a value no shared cache may store under, and
     * answers the directives it removed that declared the response
     * shareable.
     */
    private static narrowCacheControl(headers: Headers): readonly string[]
    {
        const writtenValue = headers.get("Cache-Control");

        if (writtenValue === null)
        {
            headers.set("Cache-Control", CacheHeaderGuard.PRIVATE_BY_DEFAULT);

            return [];
        }

        const parsing = CacheControlDirectives.parse(writtenValue);

        if (parsing.outcome === "unreadable")
        {
            headers.set("Cache-Control", CacheHeaderGuard.PRIVATE_AND_NEVER_STORED);

            return [];
        }

        const directives = parsing.directives;
        const declaresSharedCaching = CacheHeaderGuard.DIRECTIVES_DECLARING_SHARED_CACHING
            .some((directiveName) => directives.has(directiveName));

        if (directives.has("no-store") || (directives.hasUnqualified("private") && declaresSharedCaching === false))
        {
            return [];
        }

        const removedDirectiveNames = CacheHeaderGuard.DIRECTIVES_DECLARING_SHARED_CACHING
            .filter((directiveName) => directives.has(directiveName));

        headers.set(
            "Cache-Control",
            directives.without(CacheHeaderGuard.isDroppedWhenNarrowing).startingWith("private").toHeaderValue()
        );

        return removedDirectiveNames;
    }

    /**
     * Whether narrowing drops a directive:
     *
     * - `public`, `s-maxage` and `proxy-revalidate` let a shared cache
     *   store the response, or mean something only to one.
     * - `private`, in either form, is replaced by the plain `private` the
     *   narrowed value starts with. Written with field names
     *   (`private="set-cookie"`) it keeps only those fields from a shared
     *   cache and lets it store the rest.
     * - `no-cache` written with field names does the same, so it goes
     *   too. A plain `no-cache` stays.
     */
    private static isDroppedWhenNarrowing(directive: CacheDirective): boolean
    {
        if (directive.name === "public" || directive.name === "s-maxage" || directive.name === "proxy-revalidate")
        {
            return true;
        }

        if (directive.name === "private")
        {
            return true;
        }

        return directive.name === "no-cache" && directive.argument !== null;
    }

    private warnOncePerRoute(
        context: Context,
        removedHeaderNames: readonly string[],
        removedDirectiveNames: readonly string[]
    ): void
    {
        const routeLabel = this.routeLabels.get(context) ?? `${context.request.method} (no matched route)`;

        if (this.warnedRouteLabels.has(routeLabel))
        {
            return;
        }

        this.warnedRouteLabels.add(routeLabel);

        log().channel("HTTP").warn(
            "A response declared cacheable by shared caches was built for one visitor, so its cache headers were " +
            "narrowed to private: it set a cookie, read the session, carried the session's CSRF token, loaded the " +
            "signed-in user, or was marked with forbidSharedCaching(). A shared cache that stored it would hand one " +
            "visitor's cookie or data to the next. Declare a response public only on a route that runs neither the " +
            "session middleware nor the middleware that loads the signed-in user, and that sets no cookie. This route " +
            "is reported once.",
            {
                route: routeLabel,
                path: context.request.path,
                removedCacheControlDirectives: removedDirectiveNames,
                removedHeaders: removedHeaderNames,
            }
        );
    }
}
