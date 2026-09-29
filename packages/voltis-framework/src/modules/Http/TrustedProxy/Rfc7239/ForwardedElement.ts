/**
 * One forwarded-element of an RFC 7239 `Forwarded` header, as the proxy
 * that appended it wrote it: the `for` node (an address, `unknown`, or an
 * obfuscated `_id`, verbatim and already unquoted) and the `proto` and
 * `host` it declared — each `null` when the element omits it.
 *
 * Elements come back in document order (the first was added by the node
 * closest to the client) and untouched. The parser is a tokeniser: which
 * element's values are honoured is the resolver's decision, made by
 * walking the elements from the trusted peer inward.
 */
export class ForwardedElement
{
    private readonly forwardedForNode: string | null;
    private readonly forwardedProto: string | null;
    private readonly forwardedHost: string | null;

    public constructor(forNode: string | null, proto: string | null, host: string | null)
    {
        this.forwardedForNode = forNode;
        this.forwardedProto = proto;
        this.forwardedHost = host;
    }

    public get forNode(): string | null
    {
        return this.forwardedForNode;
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
