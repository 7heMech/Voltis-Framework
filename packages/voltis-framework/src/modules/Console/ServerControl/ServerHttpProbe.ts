import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";

export type ServerProbeResult =
    | { readonly outcome: "responded"; readonly statusCode: number; readonly latencyMs: number }
    | { readonly outcome: "unreachable"; readonly reason: string };

/**
 * One bounded HTTP round-trip against the running server — the
 * `server:start` checklist's "does it actually answer?" line and
 * `server:status`'s live probe. Any HTTP status counts as responding:
 * the probe proves the listener serves requests, not that a given
 * route exists (an app need not serve `/`).
 */
export class ServerHttpProbe
{
    public static readonly displayName: string = "ServerHttpProbe";

    public static readonly DEFAULT_TIMEOUT_MS: number = 2_000;

    public async probe(
        serverUrl: string,
        timeoutMs: number = ServerHttpProbe.DEFAULT_TIMEOUT_MS
    ): Promise<ServerProbeResult>
    {
        const requestUrl = this.toReachableUrl(serverUrl);
        const startedAtMs = performance.now();

        try
        {
            const response = await fetch(requestUrl, {
                signal: AbortSignal.timeout(timeoutMs),
                redirect: "manual",
            });

            // The connection stays open until the body is consumed or
            // cancelled — cancel explicitly so probes never hold sockets.
            await response.body?.cancel();

            return {
                outcome: "responded",
                statusCode: response.status,
                latencyMs: Math.round(performance.now() - startedAtMs),
            };
        }
        catch (probeError)
        {
            return {
                outcome: "unreachable",
                reason: ThrownValueDescriber.messageOf(probeError),
            };
        }
    }

    /**
     * A server bound to a wildcard address (`0.0.0.0`, `::`) is not
     * reachable AT that address from a client — probe loopback instead.
     */
    private toReachableUrl(serverUrl: string): string
    {
        let parsedUrl: URL;

        try
        {
            parsedUrl = new URL(serverUrl);
        }
        catch
        {
            // Unparseable URLs are probed as-is — fetch produces the
            // honest "unreachable" reason for them.
            return serverUrl;
        }

        if (parsedUrl.hostname === "0.0.0.0" || parsedUrl.hostname === "::" || parsedUrl.hostname === "[::]")
        {
            parsedUrl.hostname = "127.0.0.1";
            return parsedUrl.href;
        }

        return serverUrl;
    }
}
