import type { ForwardedHop } from "@voltis/modules/Http/TrustedProxy/ForwardedHop";

/**
 * The uniform, source-agnostic shape of the forwarded values the resolver
 * overlays onto a request. Gathered once per resolution from EITHER the
 * `X-Forwarded-*` family OR the RFC 7239 `Forwarded` header, so the chain
 * walk and the scheme / host / port overlay consume one shape regardless
 * of which header source produced it.
 *
 * `hops` is ordered CLIENT-FIRST (left = client), matching
 * `X-Forwarded-For`, and already has any chain-length cap applied. Each
 * hop names a node — the raw `for` value, normalised downstream by the
 * resolver — and, for the RFC 7239 source, carries the proto / host /
 * port its own element declared.
 *
 * `proto` / `host` / `port` are the header-wide values of the legacy
 * source: the LAST value of `X-Forwarded-Proto`, `X-Forwarded-Host` and
 * `X-Forwarded-Port` respectively, the one the nearest trusted proxy
 * wrote. They are `null` for the RFC 7239 source, whose values travel on
 * its hops, so a value missing from the honoured element falls back to
 * the local fact and never to another element. `host` may still carry a
 * `:port` authority — the resolver strips it downstream.
 */
export class ForwardedFacts
{
    private readonly forwardedHops: readonly ForwardedHop[];
    private readonly forwardedProto: string | null;
    private readonly forwardedHost: string | null;
    private readonly forwardedPort: string | null;

    public constructor(
        hops: readonly ForwardedHop[],
        proto: string | null,
        host: string | null,
        port: string | null
    )
    {
        this.forwardedHops = hops;
        this.forwardedProto = proto;
        this.forwardedHost = host;
        this.forwardedPort = port;
    }

    public get hops(): readonly ForwardedHop[]
    {
        return this.forwardedHops;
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
