/**
 * One hop of a forwarded chain, in the resolver's source-agnostic shape.
 * `node` is what the hop names as the party before it — a `for` value:
 * an address (possibly bracketed or with a `:port`), `unknown`, or an
 * obfuscated `_id` — or `null` for an RFC 7239 element that declares no
 * `for` at all. The resolver's chain walk decides what a node means; this
 * class only carries it.
 *
 * `proto`, `host` and `port` are the forwarded values the hop's own
 * element carried, written by the same proxy that named the node. Only
 * RFC 7239 elements carry them (`port` is the one embedded in the `host=`
 * authority, extracted by the resolver); a legacy `X-Forwarded-For` hop
 * names a node and carries none, because the legacy family sends proto,
 * host and port as separate, header-wide values.
 */
export class ForwardedHop
{
    private readonly forwardedNode: string | null;
    private readonly forwardedProto: string | null;
    private readonly forwardedHost: string | null;
    private readonly forwardedPort: string | null;

    public constructor(node: string | null, proto: string | null, host: string | null, port: string | null)
    {
        this.forwardedNode = node;
        this.forwardedProto = proto;
        this.forwardedHost = host;
        this.forwardedPort = port;
    }

    /**
     * A hop that only names a node — the shape of every legacy
     * `X-Forwarded-For` (or `X-Real-IP`) entry.
     */
    public static forNodeOnly(node: string): ForwardedHop
    {
        return new ForwardedHop(node, null, null, null);
    }

    public get node(): string | null
    {
        return this.forwardedNode;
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
