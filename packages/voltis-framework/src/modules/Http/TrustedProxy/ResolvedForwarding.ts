import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";

/**
 * The immutable result of resolving a request's effective client
 * address, scheme, host, and port against the trusted-proxy
 * configuration. Produced by {@link ForwardedHeaderResolver.resolve} and
 * cached for the request lifetime.
 *
 * `clientIps` is ordered CLIENT-FIRST — index 0 is the resolved client
 * (the same value as `clientIp`), and any subsequent entries are the
 * further-left, less-trustworthy, client-asserted hops. Both are `null`
 * / empty only when the raw socket peer was itself unavailable (e.g. in
 * unit tests).
 */
export class ResolvedForwarding
{
    private readonly resolvedClientIp: string | null;
    private readonly resolvedClientIps: readonly string[];
    private readonly resolvedScheme: HttpScheme;
    private readonly resolvedHost: string | null;
    private readonly resolvedPort: number | null;

    public constructor(
        clientIp: string | null,
        clientIps: readonly string[],
        scheme: HttpScheme,
        host: string | null,
        port: number | null
    )
    {
        this.resolvedClientIp = clientIp;
        this.resolvedClientIps = clientIps;
        this.resolvedScheme = scheme;
        this.resolvedHost = host;
        this.resolvedPort = port;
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
}
