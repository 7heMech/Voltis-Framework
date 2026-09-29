import type { ForwardedElement } from "@voltis/modules/Http/TrustedProxy/Rfc7239/ForwardedElement";

/**
 * The immutable result of parsing an RFC 7239 `Forwarded` header: its
 * forwarded-elements in document order, one per comma-separated element,
 * each keeping the `for` / `proto` / `host` values it declared. Produced
 * by {@link ForwardedHeaderParser.parse} and consumed by the resolver as
 * an alternate source of forwarded hops to the `X-Forwarded-*` family.
 *
 * The order is CLIENT-FIRST — the first element was added by the node
 * closest to the client, the same orientation as `X-Forwarded-For` — so
 * the resolver's right-to-left walk from the trusted peer applies to
 * elements exactly as it does to legacy hops.
 */
export class ParsedForwarded
{
    private readonly forwardedElements: readonly ForwardedElement[];

    public constructor(elements: readonly ForwardedElement[])
    {
        this.forwardedElements = elements;
    }

    public get elements(): readonly ForwardedElement[]
    {
        return this.forwardedElements;
    }
}
