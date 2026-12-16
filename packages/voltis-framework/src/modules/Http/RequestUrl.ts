import { HttpScheme } from "#voltis/modules/Http/Enums/HttpScheme";
import { PathPattern } from "#voltis/modules/Http/Routing/PathPattern";
import type { ResolvedForwarding } from "#voltis/modules/Http/TrustedProxy/ResolvedForwarding";

/**
 * The proxy-aware URL wrapper returned by `request.url` —
 * the primary URL interface.
 *
 * It is composition over the native `URL`, NOT a subclass: behind a
 * proxy the effective scheme/host/port (from `X-Forwarded-*`) differ
 * from the locally-parsed URL, and subclassing `URL` would force every
 * accessor to contradict the parent's own state. Instead this wraps one
 * native `URL` (the local parse — source of path and query) and overlays
 * a {@link ResolvedForwarding} (the effective scheme/host/port). The
 * native object stays reachable for any member not surfaced here:
 *  - `request.url.native` — the underlying `URL`.
 *  - `request.url.searchParams` / `pathname` / `hash` / `href` — direct
 *    delegations.
 *
 * Note `href` is the NATIVE (locally-parsed) href and is therefore
 * deliberately distinct from {@link full} / {@link toString}, which use
 * the effective public origin. Use `full()` for the public-facing URL;
 * `href`/`native` for the address as parsed from the socket.
 */
export class RequestUrl
{
    private readonly nativeUrl: URL;
    private readonly resolvedForwarding: ResolvedForwarding;
    private cachedSegments: readonly string[] | null = null;
    private cachedHttpHost: string | null = null;
    private cachedDecodedPath: string | null = null;

    public constructor(nativeUrl: URL, resolvedForwarding: ResolvedForwarding)
    {
        this.nativeUrl = nativeUrl;
        this.resolvedForwarding = resolvedForwarding;
    }

    /**
     * The effective scheme — `"http"` or `"https"` — proxy-aware
     * (honours a trusted `X-Forwarded-Proto`). Typed as {@link HttpScheme}
     * to match `request.scheme()` and preserve the precision the value
     * already carries.
     */
    public get scheme(): HttpScheme
    {
        return this.resolvedForwarding.scheme;
    }

    /**
     * Whether the effective scheme is HTTPS.
     */
    public isSecure(): boolean
    {
        return this.resolvedForwarding.isSecure;
    }

    /**
     * The effective host WITHOUT a port (proxy-aware via a trusted
     * `X-Forwarded-Host`). Falls back to the native URL's hostname.
     *
     * When a `config('http').trustedHosts` allowlist is configured, this
     * host has been validated by the kernel's trusted-host firewall (a
     * non-matching host is rejected with 400 before any handler runs), so
     * it is allowlist-safe inside a handler. With NO allowlist configured
     * it is merely proxy/client-asserted — do not build security-sensitive
     * absolute URLs (e.g. password-reset links) from it; use
     * `request.trustedHost()` for a guaranteed-validated host.
     */
    public get host(): string
    {
        return this.resolvedForwarding.host ?? this.nativeUrl.hostname;
    }

    /**
     * The effective port (proxy-aware via a trusted `X-Forwarded-Port`,
     * or derived from a trusted `X-Forwarded-Proto`). Falls back to the
     * native URL's port, then the scheme default (80 / 443).
     */
    public get port(): number
    {
        if (this.resolvedForwarding.port !== null)
        {
            return this.resolvedForwarding.port;
        }

        return this.derivePortFromNativeUrl();
    }

    /**
     * Host with `:port` appended, OMITTING the port when it is the
     * default for the scheme (80 for http, 443 for https). E.g.
     * `api.example.com` or `api.example.com:8443`.
     */
    public get httpHost(): string
    {
        if (this.cachedHttpHost === null)
        {
            this.cachedHttpHost = this.renderHttpHost();
        }

        return this.cachedHttpHost;
    }

    /**
     * The effective origin: `scheme://httpHost`.
     */
    public get schemeAndHttpHost(): string
    {
        return `${this.scheme}://${this.httpHost}`;
    }

    /**
     * Alias of {@link schemeAndHttpHost} — the application root URL.
     */
    public get root(): string
    {
        return this.schemeAndHttpHost;
    }

    /**
     * The external base path from a trusted `X-Forwarded-Prefix`, or `''`
     * when the app is not mounted under a sub-path (or prefix support is
     * off). Prepended to {@link full} / {@link fullWithoutQuery} so links
     * reflect the public mount point. It does NOT affect {@link path},
     * {@link segments}, {@link is}, or routing — the proxy strips the
     * prefix before forwarding, so the routed path is correct as received.
     */
    public get basePath(): string
    {
        return this.resolvedForwarding.prefix;
    }

    /**
     * The full effective URL: origin + base path + path + query string
     * (no fragment).
     */
    public full(): string
    {
        return `${this.schemeAndHttpHost}${this.basePath}${this.nativeUrl.pathname}${this.nativeUrl.search}`;
    }

    /**
     * The full effective URL without the query string (no fragment).
     */
    public fullWithoutQuery(): string
    {
        return `${this.schemeAndHttpHost}${this.basePath}${this.nativeUrl.pathname}`;
    }

    /**
     * The full effective URL with `params` merged OVER the existing query
     * (a passed key replaces any existing entries for that key; an array
     * value emits the key once per element). Operates on a copy — the
     * request's own query is never mutated.
     */
    public fullWithQuery(params: Record<string, string | readonly string[]>): string
    {
        const queryString = this.buildMergedQueryString(params);
        const base = this.fullWithoutQuery();

        return queryString.length > 0 ? `${base}?${queryString}` : base;
    }

    /**
     * The full effective URL. Lets `` `${request.url}` `` and
     * `String(request.url)` produce the public-facing absolute URL.
     */
    public toString(): string
    {
        return this.full();
    }

    /**
     * The raw pathname, percent-encoded as received (e.g. `/users/%C3%A9`).
     */
    public get path(): string
    {
        return this.nativeUrl.pathname;
    }

    /**
     * The pathname with percent-encoding decoded for display. Falls back
     * to the raw path if it contains a malformed escape sequence (so a
     * crafted path can never throw here).
     */
    public get decodedPath(): string
    {
        if (this.cachedDecodedPath === null)
        {
            this.cachedDecodedPath = this.safelyDecodePath();
        }

        return this.cachedDecodedPath;
    }

    /**
     * The path split into segments with POSITIONAL FIDELITY — only the
     * single leading-slash artefact is stripped; internal and trailing
     * empty segments (from `//` or a trailing `/`) are preserved so
     * positions stay stable. The result is frozen and cached.
     *
     *   `/`          → `[]`
     *   `/foo`       → `["foo"]`
     *   `/foo/bar`   → `["foo", "bar"]`
     *   `/foo//bar`  → `["foo", "", "bar"]`
     *   `/foo/bar/`  → `["foo", "bar", ""]`
     */
    public segments(): readonly string[]
    {
        if (this.cachedSegments === null)
        {
            this.cachedSegments = this.splitPathSegments();
        }

        return this.cachedSegments;
    }

    /**
     * The 0-indexed path segment, or `fallback` (default `undefined`)
     * when out of range. 0-indexed is the modern idiom — `segment(0)` is
     * the first segment. Negative indices are
     * treated as out of range, not from-the-end.
     */
    public segment(index: number, fallback?: string): string | undefined
    {
        const segments = this.segments();

        if (index < 0 || index >= segments.length)
        {
            return fallback;
        }

        return segments[index];
    }

    /**
     * Whether the request path matches ANY of the given segment-bounded
     * patterns (`*` = one segment, `**` = greedy tail). Full-path anchored
     * and case-sensitive. See {@link PathPattern}.
     *
     * A trailing slash is insignificant: `is("foo")` matches both `/foo`
     * and `/foo/`. This keeps `is(...)` consistent with the router, which
     * matches against the trailing-slash-normalised path (it routes
     * `/foo/` to the `/foo` route) — the pattern side is likewise
     * normalised by `normaliseRoutePath`. A consequence of treating
     * `/foo/` as equivalent to `/foo` is that `is("foo/*")` does NOT match
     * `/foo/` (there is no segment after `foo`); use `is("foo/**")` to
     * match `/foo` and everything beneath it.
     *
     * {@link segments} / {@link segment} are deliberately NOT affected —
     * they keep full positional fidelity (trailing empty segment included)
     * because positional access is a different concern from pattern
     * matching.
     */
    public is(...patterns: string[]): boolean
    {
        const segments = this.matchSegments();

        for (const pattern of patterns)
        {
            if (PathPattern.compile(pattern).matches(segments))
            {
                return true;
            }
        }

        return false;
    }

    /**
     * The path segments as the router compares them for matching:
     * {@link segments} with any trailing empty segments trimmed, mirroring
     * how `normaliseRoutePath` strips a trailing slash on the pattern
     * side. Internal empty segments (from `//`) are preserved, exactly as
     * the router preserves them. This is what makes {@link is}
     * trailing-slash-insensitive without disturbing the positional-fidelity
     * {@link segments} accessor.
     */
    private matchSegments(): readonly string[]
    {
        const segments = this.segments();
        let end = segments.length;

        while (end > 0 && segments[end - 1] === "")
        {
            end--;
        }

        return end === segments.length ? segments : segments.slice(0, end);
    }

    /**
     * The underlying native `URL` — the full escape hatch to any member
     * not surfaced on this wrapper (`origin`, `protocol`, `username`, …).
     * Reflects the LOCAL parse (internal origin when behind a proxy).
     */
    public get native(): URL
    {
        return this.nativeUrl;
    }

    /**
     * The native `URLSearchParams` (the same live instance the request's
     * `query` accessor reads from).
     */
    public get searchParams(): URLSearchParams
    {
        return this.nativeUrl.searchParams;
    }

    public get pathname(): string
    {
        return this.nativeUrl.pathname;
    }

    public get hash(): string
    {
        return this.nativeUrl.hash;
    }

    /**
     * The NATIVE (locally-parsed) absolute href — deliberately distinct
     * from {@link full} / {@link toString}, which use the effective
     * public origin. Use `full()` for the public-facing URL.
     */
    public get href(): string
    {
        return this.nativeUrl.href;
    }

    private renderHttpHost(): string
    {
        if (this.isDefaultPortForScheme())
        {
            return this.host;
        }

        return `${this.host}:${this.port}`;
    }

    private isDefaultPortForScheme(): boolean
    {
        const port = this.port;

        return (this.scheme === HttpScheme.Https && port === 443)
            || (this.scheme === HttpScheme.Http && port === 80);
    }

    private derivePortFromNativeUrl(): number
    {
        if (this.nativeUrl.port !== "")
        {
            return Number(this.nativeUrl.port);
        }

        return this.scheme === HttpScheme.Https ? 443 : 80;
    }

    private splitPathSegments(): readonly string[]
    {
        const pathname = this.nativeUrl.pathname;

        if (pathname === "/")
        {
            return Object.freeze<string[]>([]);
        }

        return Object.freeze(pathname.slice(1).split("/"));
    }

    private buildMergedQueryString(params: Record<string, string | readonly string[]>): string
    {
        const merged = new URLSearchParams(this.nativeUrl.searchParams);

        for (const key of Object.keys(params))
        {
            merged.delete(key);

            const value = params[key];

            if (typeof value === "string")
            {
                merged.append(key, value);
            }
            else
            {
                for (const item of value)
                {
                    merged.append(key, item);
                }
            }
        }

        return merged.toString();
    }

    private safelyDecodePath(): string
    {
        try
        {
            return decodeURIComponent(this.nativeUrl.pathname);
        }
        catch
        {
            return this.nativeUrl.pathname;
        }
    }
}
