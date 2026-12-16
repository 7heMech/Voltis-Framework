import { HttpScheme } from "#voltis/modules/Http/Enums/HttpScheme";

/**
 * The immutable result of resolving a request's effective client
 * address, scheme, host, port, and external base path against the
 * trusted-proxy configuration. Produced by
 * {@link ForwardedHeaderResolver.resolve} and cached for the request
 * lifetime.
 *
 * `clientIps` is ordered CLIENT-FIRST — index 0 is the resolved client
 * (the same value as `clientIp`), and any subsequent entries are the
 * further-left, less-trustworthy, client-asserted hops. Both are `null`
 * / empty only when the raw socket peer was itself unavailable (e.g. in
 * unit tests).
 *
 * `prefix` is the external base path from a trusted `X-Forwarded-Prefix`
 * (`''` when none); it feeds URL generation only, never routing.
 * `hasConflictingForwardedHeaders` flags a request that arrived, under
 * RFC 7239 mode, with BOTH the `Forwarded` header and a legacy
 * `X-Forwarded-*` header — the kernel's forwarded-header firewall reads it
 * to reject the request with 400.
 */
export class ResolvedForwarding
{
    private readonly resolvedClientIp: string | null;
    private readonly resolvedClientIps: readonly string[];
    private readonly resolvedScheme: HttpScheme;
    private readonly resolvedHost: string | null;
    private readonly resolvedPort: number | null;
    private readonly resolvedPrefix: string;
    private readonly conflictingForwardedHeaders: boolean;

    public constructor(
        clientIp: string | null,
        clientIps: readonly string[],
        scheme: HttpScheme,
        host: string | null,
        port: number | null,
        prefix: string,
        hasConflictingForwardedHeaders: boolean
    )
    {
        this.resolvedClientIp = clientIp;
        this.resolvedClientIps = clientIps;
        this.resolvedScheme = scheme;
        this.resolvedHost = host;
        this.resolvedPort = port;
        this.resolvedPrefix = prefix;
        this.conflictingForwardedHeaders = hasConflictingForwardedHeaders;
    }

    public get clientIp(): string | null
    {
        return this.resolvedClientIp;
    }

    public get clientIps(): readonly string[]
    {
        return this.resolvedClientIps;
    }

    public get scheme(): HttpScheme
    {
        return this.resolvedScheme;
    }

    public get isSecure(): boolean
    {
        return this.resolvedScheme === HttpScheme.Https;
    }

    public get host(): string | null
    {
        return this.resolvedHost;
    }

    public get port(): number | null
    {
        return this.resolvedPort;
    }

    /**
     * The external base path from a trusted `X-Forwarded-Prefix`, or `''`
     * when none. Always normalised to a single leading slash with no
     * trailing slash (e.g. `/api`).
     */
    public get prefix(): string
    {
        return this.resolvedPrefix;
    }

    /**
     * Whether this request presented both the RFC 7239 `Forwarded` header
     * and a legacy `X-Forwarded-*` header under RFC 7239 mode — an
     * ambiguous combination the kernel firewall rejects with 400.
     */
    public get hasConflictingForwardedHeaders(): boolean
    {
        return this.conflictingForwardedHeaders;
    }
}
