/**
 * The immutable result of parsing an RFC 7239 `Forwarded` header. Produced
 * by {@link ForwardedHeaderParser.parse} and consumed by the resolver as
 * an alternate source of forwarded facts to the `X-Forwarded-*` family.
 *
 * `forNodes` is ordered with the CLIENT-MOST node first — the same
 * orientation as `X-Forwarded-For` (left = client) — so the resolver's
 * existing right-to-left peel applies unchanged. Each node is the raw,
 * already-unquoted `for=` value (e.g. `192.0.2.60`, `[2001:db8::1]:443`,
 * `unknown`, `_hidden`), ready for the resolver's hop normalisation.
 *
 * `proto` / `host` are taken from the client-most element that declares
 * them, matching the leftmost-token semantics of `X-Forwarded-Proto` /
 * `X-Forwarded-Host`.
 */
export class ParsedForwarded
{
    private readonly forwardedForNodes: readonly string[];
    private readonly forwardedProto: string | null;
    private readonly forwardedHost: string | null;

    public constructor(forNodes: readonly string[], proto: string | null, host: string | null)
    {
        this.forwardedForNodes = forNodes;
        this.forwardedProto = proto;
        this.forwardedHost = host;
    }

    public get forNodes(): readonly string[]
    {
        return this.forwardedForNodes;
    }

    public get proto(): string | null
    {
        return this.forwardedProto;
    }

    public get host(): string | null
    {
        return this.forwardedHost;
    }
}
