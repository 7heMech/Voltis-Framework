/**
 * The address a person or a client opens a running server at. A server
 * listening on every address (`0.0.0.0`, or `::` for IPv6) records the
 * address it bound, which names no host a browser can open, so
 * `127.0.0.1` stands in for it, the machine's own address. Any other
 * address is what the server named, as it was given.
 */
export class ReachableServerUrl
{
    public static readonly displayName: string = "ReachableServerUrl";

    /** The host names a server listening on every address records, as a URL's `hostname` reads them. */
    private static readonly EVERY_ADDRESS_HOST_NAMES: readonly string[] = ["0.0.0.0", "[::]", "::"];

    private static readonly LOOPBACK_ADDRESS: string = "127.0.0.1";

    /**
     * `serverUrl` with `127.0.0.1` in place of an every-address host. A
     * value that does not parse as a URL is returned unchanged, for the
     * caller to show or try as it is.
     */
    public static of(serverUrl: string): string
    {
        if (URL.canParse(serverUrl) === false)
        {
            return serverUrl;
        }

        const address = new URL(serverUrl);

        if (ReachableServerUrl.EVERY_ADDRESS_HOST_NAMES.includes(address.hostname) === false)
        {
            return serverUrl;
        }

        address.hostname = ReachableServerUrl.LOOPBACK_ADDRESS;

        return address.href;
    }
}
