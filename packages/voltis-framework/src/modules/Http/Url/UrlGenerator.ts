import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { RouteQueryString } from "@voltis/modules/Http/Routing/RouteQueryString";
import { SameOriginPath } from "@voltis/modules/Http/Url/SameOriginPath";
import { InvalidApplicationUrlError } from "@voltis/modules/Http/Url/InvalidApplicationUrlError";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { Uri } from "@voltis/modules/Http/Url/Uri";
import type { NamedRouteRegistry } from "@voltis/modules/Http/Routing/NamedRouteRegistry";
import type { NamedRouteEntry } from "@voltis/modules/Http/Routing/Types/NamedRouteEntry";
import type { ControllerActionRouteIndex } from "@voltis/modules/Http/Routing/ControllerActionRouteIndex";
import type { RouteParameterMap } from "@voltis/modules/Http/Routing/Types/RouteParameterMap";
import type { UrlGenerationOptions } from "@voltis/modules/Http/Url/Types/UrlGenerationOptions";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { ControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";

// The reserved query parameter carrying the signature token on a signed URL.
const SIGNATURE_PARAMETER = "signature";

/**
 * Generates application URLs from route names and arbitrary paths — the public
 * face of outbound URL generation.
 *
 * It is request-INDEPENDENT: absolute URLs are built against the configured
 * `app.url`, never the incoming request's `Host`. This is deterministic,
 * works identically inside a request, a queued job, a CLI command, or a mailer,
 * and removes the Host-header spoofing surface that request-host-based
 * generation carries. Resolve it from the container (it is a framework
 * singleton) anywhere a URL is needed.
 *
 * Signing (`signedRoute` / `temporarySignedRoute` / `hasValidSignature`),
 * `Uri`-returning companions, and controller-action URLs build on top of `to`
 * and `route` in their respective collaborators.
 */
export class UrlGenerator
{
    public static readonly displayName: string = "UrlGenerator";

    private readonly namedRouteRegistry: NamedRouteRegistry;
    private readonly controllerActionRouteIndex: ControllerActionRouteIndex;
    private readonly routeUrlMaterialiser: RouteUrlMaterialiser;
    private readonly urlSigner: UrlSigner;
    // `app.url` is resolved LAZILY, not at construction, so the generator can be
    // built at boot (to thread into the per-request Context) without forcing
    // `app.url` to exist. The first URL built resolves, normalises, and caches
    // it, and fails loud (ConfigKeyMissingError) if it is genuinely missing: an
    // absolute URL is built on it, and a path-only URL is put under its path.
    private readonly applicationUrlResolver: () => string;
    private applicationUrlCache: string | null = null;
    private applicationBasePathCache: string | null = null;

    public constructor(
        namedRouteRegistry: NamedRouteRegistry,
        controllerActionRouteIndex: ControllerActionRouteIndex,
        routeUrlMaterialiser: RouteUrlMaterialiser,
        urlSigner: UrlSigner,
        applicationUrlResolver: () => string
    )
    {
        this.namedRouteRegistry = namedRouteRegistry;
        this.controllerActionRouteIndex = controllerActionRouteIndex;
        this.routeUrlMaterialiser = routeUrlMaterialiser;
        this.urlSigner = urlSigner;
        this.applicationUrlResolver = applicationUrlResolver;
    }

    /**
     * Build a URL for an arbitrary path, optionally merging query parameters
     * over any already present in the path. Absolute by default.
     *
     *     urls.to("/docs", { page: 2 });   // https://app.test/docs?page=2
     *
     * The path is always coerced to a SAME-ORIGIN reference: a hostile value
     * such as `//evil.com` or `/\evil.com` can never produce an off-site URL
     * (see {@link SameOriginPath}). To redirect off-site deliberately, use
     * `context.redirect.away(...)` — the explicit escape hatch.
     */
    public to(path: string, query?: RouteParameterMap, options?: UrlGenerationOptions): string
    {
        const relativeUrl = this.appendQueryString(SameOriginPath.coerce(path), query);
        return this.applyBase(relativeUrl, options);
    }

    /**
     * Build a URL for a named route, substituting `parameters` into the path
     * and appending any leftover parameters as a query string. Absolute by
     * default. Throws `UnknownRouteNameError` for an unregistered name and
     * `Missing` / `InvalidRouteParameterError` for bad parameters.
     *
     *     urls.route("users.show", { id: 1 });   // https://app.test/users/1
     */
    public route(name: string, parameters?: RouteParameterMap, options?: UrlGenerationOptions): string
    {
        const entry = this.namedRouteRegistry.requireByName(name);
        return this.applyBase(this.materialiseRelativeUrl(entry, parameters), options);
    }

    /**
     * Build a URL for the route bound to a controller action reference
     * (`UserController.show`), substituting `parameters` like {@link route}.
     * Absolute by default. Throws `UnknownRouteActionError` when no route uses
     * the action, or `AmbiguousRouteActionError` when more than one does.
     *
     *     urls.action(UserController.show, { id: 1 });
     */
    public action(
        action: ControllerActionReference,
        parameters?: RouteParameterMap,
        options?: UrlGenerationOptions
    ): string
    {
        const entry = this.controllerActionRouteIndex.requireByAction(action.controllerClass, action.methodName);
        return this.applyBase(this.materialiseRelativeUrl(entry, parameters), options);
    }

    /**
     * Build a signed URL for a named route. A `signature` query parameter is
     * appended that binds the route's name, path, and query — any tampering
     * invalidates it. Use for publicly-reachable links that must resist URL
     * manipulation (unsubscribe, email verification, temporary downloads).
     *
     *     urls.signedRoute("unsubscribe", { user: 1 });
     */
    public signedRoute(name: string, parameters?: RouteParameterMap, options?: UrlGenerationOptions): string
    {
        return this.buildSignedRoute(name, parameters, null, options);
    }

    /**
     * Build a signed URL for a named route that expires at `expiresAt`. The
     * expiry is bound into the signature, so it cannot be altered without
     * invalidating the URL, and verification rejects the link once elapsed.
     *
     *     urls.temporarySignedRoute("download", Clock.now().plus(...), { file: 9 });
     */
    public temporarySignedRoute(
        name: string,
        expiresAt: Instant,
        parameters?: RouteParameterMap,
        options?: UrlGenerationOptions
    ): string
    {
        return this.buildSignedRoute(name, parameters, expiresAt, options);
    }

    /**
     * Whether the incoming request carries a valid, unexpired signature for the
     * route it matched. The companion to {@link signedRoute} — call it inside the
     * signed route's handler, or use the `signed` middleware to enforce it.
     */
    public hasValidSignature(request: HttpRequest): boolean
    {
        return this.verifyRequestSignature(request, []);
    }

    /**
     * Like {@link hasValidSignature}, but excludes the named query parameters
     * from the signature check — for parameters a client may legitimately add
     * after the URL was signed (e.g. pagination). Ignored parameters are, by
     * definition, unprotected and may be altered by anyone.
     */
    public hasValidSignatureWhileIgnoring(request: HttpRequest, ignoredParameters: readonly string[]): boolean
    {
        return this.verifyRequestSignature(request, ignoredParameters);
    }

    /**
     * The {@link Uri} form of {@link to} — an absolute, fluently-adaptable URI.
     */
    public toUri(path: string, query?: RouteParameterMap): Uri
    {
        return Uri.of(this.to(path, query));
    }

    /**
     * The {@link Uri} form of {@link route}.
     */
    public routeUri(name: string, parameters?: RouteParameterMap): Uri
    {
        return Uri.of(this.route(name, parameters));
    }

    /**
     * The {@link Uri} form of {@link signedRoute}.
     */
    public signedRouteUri(name: string, parameters?: RouteParameterMap): Uri
    {
        return Uri.of(this.signedRoute(name, parameters));
    }

    /**
     * The {@link Uri} form of {@link temporarySignedRoute} — carries the same
     * expiry-bound signature, returned as an absolute, fluently-adaptable URI.
     */
    public temporarySignedRouteUri(name: string, expiresAt: Instant, parameters?: RouteParameterMap): Uri
    {
        return Uri.of(this.temporarySignedRoute(name, expiresAt, parameters));
    }

    /**
     * The {@link Uri} form of {@link action}.
     */
    public actionUri(action: ControllerActionReference, parameters?: RouteParameterMap): Uri
    {
        return Uri.of(this.action(action, parameters));
    }

    private buildSignedRoute(
        name: string,
        parameters: RouteParameterMap | undefined,
        expiresAt: Instant | null,
        options?: UrlGenerationOptions
    ): string
    {
        const entry = this.namedRouteRegistry.requireByName(name);
        const relativeUrl = this.materialiseRelativeUrl(entry, parameters);
        const canonicalString = this.canonicalSigningString(name, relativeUrl);
        const token = this.urlSigner.createSignature(canonicalString, expiresAt);

        return this.applyBase(this.appendSignatureParameter(relativeUrl, token), options);
    }

    // Materialise a route entry to a relative path-and-query, then coerce it to a
    // guaranteed same-origin reference. The coercion is a no-op for ordinary
    // routes (segment joining already yields a single leading slash) and only
    // bites the pathological case of a greedy `**` capture whose supplied value
    // begins with `/` — which would otherwise materialise to `//evil.com`. Done
    // BEFORE the signing canonical string is built so sign and verify agree.
    private materialiseRelativeUrl(entry: NamedRouteEntry, parameters?: RouteParameterMap): string
    {
        return SameOriginPath.coerce(this.routeUrlMaterialiser.materialise(entry, parameters));
    }

    private verifyRequestSignature(request: HttpRequest, ignoredParameters: readonly string[]): boolean
    {
        const token = request.url.searchParams.get(SIGNATURE_PARAMETER);

        if (token === null)
        {
            return false;
        }

        const routeName = request.route?.name ?? "";
        const relativeUrl = this.rebuildRequestRelativeUrl(request, ignoredParameters);
        const canonicalString = this.canonicalSigningString(routeName, relativeUrl);

        return this.urlSigner.verifySignature(canonicalString, token);
    }

    // The exact bytes the signature is computed over: the route's resolved name,
    // then its relative path-and-query. Host-independent so a link minted against
    // `app.url` still verifies behind a proxy that rewrites the forwarded host.
    // Built identically on the sign and verify paths — the HMAC depends on it.
    private canonicalSigningString(routeName: string, relativeUrl: string): string
    {
        return `${routeName}\n${relativeUrl}`;
    }

    private appendSignatureParameter(relativeUrl: string, token: string): string
    {
        const separator = relativeUrl.includes("?") ? "&" : "?";

        // The token is `vs1.<kid>.<base64url>.<base64url>` — every character is
        // URL-safe in a query value, so no escaping is needed.
        return `${relativeUrl}${separator}${SIGNATURE_PARAMETER}=${token}`;
    }

    private rebuildRequestRelativeUrl(request: HttpRequest, ignoredParameters: readonly string[]): string
    {
        const ignored = new Set(ignoredParameters);
        const entries: Array<[string, string]> = [];

        for (const [key, value] of request.url.searchParams)
        {
            if (key === SIGNATURE_PARAMETER || ignored.has(key) === true)
            {
                continue;
            }

            entries.push([key, value]);
        }

        const queryString = RouteQueryString.fromEntries(entries);
        const path = request.normalisedPath;

        return queryString.length === 0 ? path : `${path}?${queryString}`;
    }

    private applyBase(relativeUrl: string, options?: UrlGenerationOptions): string
    {
        if (options?.absolute === false)
        {
            return this.underApplicationBasePath(relativeUrl);
        }

        return `${this.resolveApplicationUrl()}${relativeUrl}`;
    }

    /**
     * The path-only form of a URL: `relativeUrl` under the path `app.url`
     * holds, so an application served below a path, as at
     * `https://example.com/shop`, has its links under `/shop`, as its
     * absolute URLs are. With an `app.url` that holds no path, or the empty
     * opt-out, it is `relativeUrl` itself. The joined path is coerced again,
     * so the configured path can never make it a link to another host.
     */
    private underApplicationBasePath(relativeUrl: string): string
    {
        const applicationBasePath = this.resolveApplicationBasePath();

        return applicationBasePath === "" ? relativeUrl : SameOriginPath.coerce(`${applicationBasePath}${relativeUrl}`);
    }

    /**
     * The path `app.url` holds, with no closing `/`: `/shop` for an
     * application served at `https://example.com/shop`, and `""` for one
     * served at the root of its address, or with the empty opt-out.
     * Throws `InvalidApplicationUrlError` when `app.url` is not a valid
     * absolute URL, which the boot refuses before anything reads this.
     */
    public get applicationBasePath(): string
    {
        return this.resolveApplicationBasePath();
    }

    /** The path `app.url` holds, with no closing `/`: `/shop`, or `""` for none. */
    private resolveApplicationBasePath(): string
    {
        if (this.applicationBasePathCache === null)
        {
            const applicationUrl = this.normalisedApplicationUrl();

            this.applicationBasePathCache = applicationUrl === "" ? "" : UrlGenerator.basePathOf(applicationUrl);
        }

        return this.applicationBasePathCache;
    }

    private static basePathOf(applicationUrl: string): string
    {
        let pathname: string;

        try
        {
            pathname = new URL(applicationUrl).pathname;
        }
        catch (parseError)
        {
            throw new InvalidApplicationUrlError(
                "Cannot build a URL: 'app.url' is not a valid absolute URL, so the path it holds cannot be read.",
                { cause: parseError }
            );
        }

        return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
    }

    private normalisedApplicationUrl(): string
    {
        if (this.applicationUrlCache === null)
        {
            this.applicationUrlCache = this.normaliseApplicationUrl(this.applicationUrlResolver());
        }

        return this.applicationUrlCache;
    }

    private resolveApplicationUrl(): string
    {
        const applicationUrl = this.normalisedApplicationUrl();

        if (applicationUrl === "")
        {
            // `app.url` is the empty-string opt-out, yet an absolute URL was
            // requested. Fail loud rather than emit a silently relative URL where
            // the caller asked for an absolute one. (Boot validation already
            // accepts "" as the opt-out; this is its matching use-time guard.)
            throw new InvalidApplicationUrlError(
                "Cannot build an absolute URL: 'app.url' is empty (the opt-out value). " +
                "Set 'app.url' to your public URL, or pass { absolute: false } for a relative URL. A link in a mail " +
                "is always a full URL, so an app that sends mail with links needs 'app.url' set."
            );
        }

        return applicationUrl;
    }

    private appendQueryString(pathWithOptionalQuery: string, query?: RouteParameterMap): string
    {
        if (query === undefined)
        {
            return pathWithOptionalQuery;
        }

        const queryIndex = pathWithOptionalQuery.indexOf("?");
        const pathPart = queryIndex === -1 ? pathWithOptionalQuery : pathWithOptionalQuery.slice(0, queryIndex);
        const existingQuery = queryIndex === -1 ? "" : pathWithOptionalQuery.slice(queryIndex + 1);

        const merged = new URLSearchParams(existingQuery);

        for (const key of Object.keys(query))
        {
            merged.set(key, String(query[key]));
        }

        // Deterministic ordering — a passed key replaces any existing value.
        merged.sort();
        const queryString = merged.toString();

        return queryString.length === 0 ? pathPart : `${pathPart}?${queryString}`;
    }

    private normaliseApplicationUrl(applicationUrl: string): string
    {
        // Strip a trailing slash so `${base}${relativePath}` never doubles it.
        return applicationUrl.endsWith("/") ? applicationUrl.slice(0, -1) : applicationUrl;
    }
}
