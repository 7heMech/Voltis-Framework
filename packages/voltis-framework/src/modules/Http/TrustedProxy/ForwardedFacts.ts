/**
 * The uniform, source-agnostic shape of the forwarded values the resolver
 * overlays onto a request. Gathered once per resolution from EITHER the
 * `X-Forwarded-*` family OR the RFC 7239 `Forwarded` header, so the
 * existing peel / overlay logic (`normaliseAndFilterChain`,
 * `resolveScheme` / `resolveHost` / `resolvePort`) consumes one shape
 * regardless of which header source produced it.
 *
 * `forChain` is ordered CLIENT-FIRST (left = client), matching
 * `X-Forwarded-For`, and already has any chain-length cap applied. The
 * raw hop strings (which may carry brackets or a `:port`) are normalised
 * downstream by the resolver. `proto` / `host` / `port` are the single
 * effective tokens (leftmost for the `X-Forwarded-*` source). `host` may
 * still carry a `:port` authority — the resolver strips it downstream.
 * `port` is the public-facing port as its own token: the dedicated
 * `X-Forwarded-Port` value for the legacy source, or the port extracted
 * from the `host=` authority for the RFC 7239 source (§5.3 carries the
 * port inside `host=`, with no separate port parameter). `port` is `null`
 * when none was forwarded.
 */
export class ForwardedFacts
{
    private readonly forwardedForChain: readonly string[];
    private readonly forwardedProto: string | null;
    private readonly forwardedHost: string | null;
    private readonly forwardedPort: string | null;

    public constructor(
        forChain: readonly string[],
        proto: string | null,
        host: string | null,
        port: string | null
    )
    {
        this.forwardedForChain = forChain;
        this.forwardedProto = proto;
        this.forwardedHost = host;
        this.forwardedPort = port;
    }

    public get forChain(): readonly string[]
    {
        return this.forwardedForChain;
    }

    public get proto(): string | null
    {
        return this.forwardedProto;
    }

    public get host(): string | null
    {
        return this.forwardedHost;
    }

    public get port(): string | null
    {
        return this.forwardedPort;
    }
}
