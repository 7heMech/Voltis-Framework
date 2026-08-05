import { afterEach, describe, expect, test } from "bun:test";

import { ServerHttpProbe } from "@voltis/modules/Console/ServerControl/ServerHttpProbe";

/**
 * ServerHttpProbe performs one bounded HTTP round-trip and reports a
 * discriminated result — never throws. Every test here drives the
 * probe against a REAL Bun.serve socket (or a genuinely dead one), so
 * the suite pins the actual wire contract: any HTTP status counts as
 * responding, wildcard bind addresses are remapped to loopback before
 * dialling, and every failure mode collapses to an "unreachable"
 * result carrying the fetch rejection as its reason.
 */
type TrackedServer = ReturnType<typeof Bun.serve>;

const runningServers: TrackedServer[] = [];

afterEach(() =>
{
    for (const server of runningServers)
    {
        server.stop(true);
    }

    runningServers.length = 0;
});

function trackServer(server: TrackedServer): TrackedServer
{
    runningServers.push(server);

    return server;
}

/** A real listener on the given hostname answering every request with one fixed status. */
function startStatusServer(hostname: string, statusCode: number): TrackedServer
{
    return trackServer(Bun.serve({
        hostname: hostname,
        port: 0,
        fetch: (): Response => new Response("probe target", { status: statusCode }),
    }));
}

/**
 * Listeners on BOTH loopback families sharing one port, for probing
 * `localhost` URLs. The name `localhost` is resolver-dependent: Linux
 * images commonly order `::1` first in /etc/hosts while macOS dials
 * `127.0.0.1`, and `Bun.serve({ hostname: "localhost" })` binds only
 * ONE of the two — so a single-family listener makes the probe's
 * connect succeed or fail on resolver configuration, not on the
 * probe's behaviour. Regression: exactly that made this suite green
 * on macOS and red inside a Linux dev container.
 *
 * An environment without usable IPv6 loopback keeps the IPv4 listener
 * only — its resolver cannot successfully dial `::1` either, so IPv4
 * is the family `localhost` reaches there.
 */
function startLocalhostStatusServer(statusCode: number): number
{
    const respondWithStatus = (): Response => new Response("probe target", { status: statusCode });

    for (let bindAttempt = 1; bindAttempt <= 5; bindAttempt += 1)
    {
        const ipv4Listener = trackServer(Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: respondWithStatus,
        }));
        const sharedPort = ipv4Listener.port;

        // `Server.port` is optional in Bun's types only for unix-socket
        // servers; a freshly bound host:port listener always has one.
        if (sharedPort === undefined)
        {
            throw new Error("The IPv4 loopback listener reported no bound port.");
        }

        try
        {
            trackServer(Bun.serve({
                hostname: "::1",
                port: sharedPort,
                fetch: respondWithStatus,
            }));

            return sharedPort;
        }
        catch (ipv6BindError)
        {
            if ((ipv6BindError as NodeJS.ErrnoException).code === "EADDRINUSE")
            {
                // Another process holds this port on IPv6 — release the
                // IPv4 half and try a fresh OS-assigned pair.
                ipv4Listener.stop(true);
                continue;
            }

            // No usable IPv6 loopback in this environment: `::1` is not
            // dialable here at all, so the IPv4 listener alone is what
            // `localhost` reaches.
            return sharedPort;
        }
    }

    throw new Error("Could not co-bind 127.0.0.1 and ::1 on a shared port after 5 attempts.");
}

/**
 * A listener that answers `/target` with 200 and everything else with
 * a 302 pointing at `/target`, counting how many times the redirect
 * target is actually requested — the counter is the proof of whether
 * the probe follows Location headers.
 */
function startRedirectingServer(): { readonly server: TrackedServer; readonly targetRequestCount: () => number }
{
    let targetRequests = 0;

    const server = trackServer(Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request: Request): Response =>
        {
            if (new URL(request.url).pathname === "/target")
            {
                targetRequests += 1;

                return new Response("redirect landing", { status: 200 });
            }

            return new Response(null, { status: 302, headers: { Location: "/target" } });
        },
    }));

    return { server: server, targetRequestCount: (): number => targetRequests };
}

/** A listener that records the path of the last request it served, so a test can prove which URL was actually dialled. */
function startPathRecordingServer(hostname: string): { readonly server: TrackedServer; readonly lastRequestedPath: () => string | null }
{
    let lastPath: string | null = null;

    const server = trackServer(Bun.serve({
        hostname: hostname,
        port: 0,
        fetch: (request: Request): Response =>
        {
            lastPath = new URL(request.url).pathname;

            return new Response("recorded", { status: 200 });
        },
    }));

    return { server: server, lastRequestedPath: (): string | null => lastPath };
}

/** A listener whose handler never settles — the connection stays open until the probe's own timeout aborts it. */
function startParkedServer(): TrackedServer
{
    return trackServer(Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (): Promise<Response> => new Promise<Response>(() =>
        {
            // Deliberately never resolves: the probe must give up via its own AbortSignal.timeout.
        }),
    }));
}

/**
 * A loopback URL whose port was just bound and released — connecting
 * to it is refused immediately, giving a fast, real "unreachable"
 * probe without waiting out the probe timeout.
 */
function releasedLoopbackPortUrl(): string
{
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (): Response => new Response(""),
    });
    const releasedPort = server.port;

    server.stop(true);

    return `http://127.0.0.1:${releasedPort}/`;
}

/** Some environments (containers, IPv6-disabled hosts) cannot bind IPv6 loopback — the IPv6 cases skip honestly there. */
function detectIpv6LoopbackSupport(): boolean
{
    try
    {
        const probeServer = Bun.serve({
            hostname: "::1",
            port: 0,
            fetch: (): Response => new Response(""),
        });

        probeServer.stop(true);

        return true;
    }
    catch (bindError)
    {
        console.warn(`IPv6 loopback unavailable — skipping the [::] wildcard probes: ${String(bindError)}`);

        return false;
    }
}

const hasIpv6Loopback = detectIpv6LoopbackSupport();

/** Generous ceiling for a loopback round-trip — latency far beyond this means the measurement itself is broken. */
const LOCAL_LATENCY_CEILING_MS = 5_000;

describe("ServerHttpProbe", () =>
{
    describe("public contract", () =>
    {
        test("exposes a minification-safe displayName and a two-second default timeout for callers that omit timeoutMs", () =>
        {
            expect(ServerHttpProbe.displayName).toBe("ServerHttpProbe");
            expect(ServerHttpProbe.DEFAULT_TIMEOUT_MS).toBe(2_000);
        });
    });

    describe("responding servers", () =>
    {
        test("a real loopback listener yields a responded outcome carrying the server's exact status code and a measured whole-millisecond latency", async () =>
        {
            const server = startStatusServer("127.0.0.1", 418);

            const result = await new ServerHttpProbe().probe(`http://127.0.0.1:${server.port}/`);

            expect(result.outcome).toBe("responded");

            if (result.outcome !== "responded")
            {
                throw new Error("unreachable");
            }

            expect(result.statusCode).toBe(418);

            // Latency is reported in whole milliseconds, non-negative and finite —
            // never NaN, never a negative clock artefact, never an unrounded float.
            expect(Number.isInteger(result.latencyMs)).toBe(true);
            expect(result.latencyMs).toBeGreaterThanOrEqual(0);
            expect(result.latencyMs).toBeLessThanOrEqual(LOCAL_LATENCY_CEILING_MS);
        });

        test("a 3xx response with a Location header is reported as responded with the redirect status itself — redirect: \"manual\" means the probe never follows the Location", async () =>
        {
            const { server, targetRequestCount } = startRedirectingServer();

            const result = await new ServerHttpProbe().probe(`http://127.0.0.1:${server.port}/`);

            expect(result.outcome).toBe("responded");

            if (result.outcome !== "responded")
            {
                throw new Error("unreachable");
            }

            // 302, not the 200 the redirect target would have returned.
            expect(result.statusCode).toBe(302);

            // The redirect target was never requested — the probe reports the
            // redirect rather than chasing it.
            expect(targetRequestCount()).toBe(0);
        });

        test("any HTTP status counts as responding: a 404 from the handler is a responded outcome, because the probe proves the listener serves requests, not that a route exists", async () =>
        {
            const server = startStatusServer("127.0.0.1", 404);

            const result = await new ServerHttpProbe().probe(`http://127.0.0.1:${server.port}/`);

            expect(result.outcome).toBe("responded");

            if (result.outcome !== "responded")
            {
                throw new Error("unreachable");
            }

            expect(result.statusCode).toBe(404);
        });
    });

    describe("wildcard address remapping", () =>
    {
        test("probing the 0.0.0.0 wildcard URL reaches a listener bound to 0.0.0.0, preserving the port and path of the original URL", async () =>
        {
            const { server, lastRequestedPath } = startPathRecordingServer("0.0.0.0");

            const result = await new ServerHttpProbe().probe(`http://0.0.0.0:${server.port}/healthz`);

            expect(result.outcome).toBe("responded");

            if (result.outcome !== "responded")
            {
                throw new Error("unreachable");
            }

            expect(result.statusCode).toBe(200);

            // Only the hostname is rewritten — the request that arrived carries
            // the probed URL's own path, on the probed URL's own port.
            expect(lastRequestedPath()).toBe("/healthz");
        });

        test.if(hasIpv6Loopback)("probing the [::] wildcard URL reaches a dual-stack listener bound to ::", async () =>
        {
            const server = startStatusServer("::", 418);

            const result = await new ServerHttpProbe().probe(`http://[::]:${server.port}/`);

            expect(result.outcome).toBe("responded");

            if (result.outcome !== "responded")
            {
                throw new Error("unreachable");
            }

            expect(result.statusCode).toBe(418);
        });

        test.if(hasIpv6Loopback)("the [::] wildcard is remapped to IPv4 loopback before dialling: against a listener bound only to ::1 the probe reports unreachable", async () =>
        {
            // Discriminating setup: the kernel routes a raw connection to the
            // [::] destination onto IPv6 loopback, so an un-remapped fetch of
            // http://[::]:<port>/ WOULD reach this ::1-only listener and
            // respond. The probe reporting unreachable is therefore only
            // possible because it rewrote the hostname to 127.0.0.1, where
            // nothing is listening on this port.
            const server = startStatusServer("::1", 200);

            const result = await new ServerHttpProbe().probe(`http://[::]:${server.port}/`);

            expect(result.outcome).toBe("unreachable");

            if (result.outcome !== "unreachable")
            {
                throw new Error("unreachable");
            }

            expect(result.reason.length).toBeGreaterThan(0);
            expect(result.reason).toContain("Unable to connect");
        });
    });

    describe("non-wildcard hostnames are preserved", () =>
    {
        test("a localhost URL dials localhost successfully — the probe hands non-wildcard hostnames to fetch untouched, on whichever loopback family the resolver picks", async () =>
        {
            // With listeners on both loopback families, "responded" here
            // proves the probe passed `localhost` through to a successful
            // dial regardless of resolver family order. Whether localhost
            // is absent from the wildcard remap set is discriminated by
            // the [::] tests above — dual-family listeners cannot tell a
            // preserved localhost from a remapped one, and a single-family
            // listener would pin the resolver, not the probe.
            const sharedPort = startLocalhostStatusServer(204);

            const result = await new ServerHttpProbe().probe(`http://localhost:${sharedPort}/`);

            expect(result.outcome).toBe("responded");

            if (result.outcome !== "responded")
            {
                throw new Error("unreachable");
            }

            expect(result.statusCode).toBe(204);
        });

        test("a URL carrying userinfo credentials still probes its real host — the credentials do not derail parsing or the dial", async () =>
        {
            const server = startStatusServer("127.0.0.1", 207);

            const result = await new ServerHttpProbe().probe(`http://user:secret@127.0.0.1:${server.port}/`);

            expect(result.outcome).toBe("responded");

            if (result.outcome !== "responded")
            {
                throw new Error("unreachable");
            }

            expect(result.statusCode).toBe(207);
        });

        test("an unreachable non-wildcard URL stays unreachable — a dead 127.0.0.1 port is never rewritten into something routable", async () =>
        {
            const deadUrl = releasedLoopbackPortUrl();

            const result = await new ServerHttpProbe().probe(deadUrl);

            expect(result.outcome).toBe("unreachable");

            if (result.outcome !== "unreachable")
            {
                throw new Error("unreachable");
            }

            expect(result.reason.length).toBeGreaterThan(0);

            // The connection-refused reason, not a timeout — the probe dialled
            // the exact dead port it was given and reported the refusal.
            expect(result.reason).toContain("Unable to connect");
        });
    });

    describe("unreachable outcomes", () =>
    {
        test("a handler that never responds is abandoned by the probe's own timeout — unreachable with the timeout as the reason, not a hang", async () =>
        {
            const server = startParkedServer();

            const result = await new ServerHttpProbe().probe(`http://127.0.0.1:${server.port}/`, 150);

            expect(result.outcome).toBe("unreachable");

            if (result.outcome !== "unreachable")
            {
                throw new Error("unreachable");
            }

            // AbortSignal.timeout's TimeoutError, distinct from the
            // connection-refused reason of a dead port.
            expect(result.reason).toContain("timed out");
        });
    });

    describe("malformed URLs never throw", () =>
    {
        test("a string that is not a URL resolves to unreachable carrying the fetch rejection — the probe reports rather than throwing", async () =>
        {
            // A throw here would fail the test directly: the awaited call
            // settling to a result IS the never-throws contract.
            const result = await new ServerHttpProbe().probe("not a url");

            expect(result.outcome).toBe("unreachable");

            if (result.outcome !== "unreachable")
            {
                throw new Error("unreachable");
            }

            expect(result.reason.length).toBeGreaterThan(0);

            // The invalid-URL rejection, not a connection or timeout failure.
            expect(result.reason).toContain("invalid");
        });

        test("an empty string URL resolves to unreachable carrying the blank-URL rejection", async () =>
        {
            const result = await new ServerHttpProbe().probe("");

            expect(result.outcome).toBe("unreachable");

            if (result.outcome !== "unreachable")
            {
                throw new Error("unreachable");
            }

            expect(result.reason.length).toBeGreaterThan(0);
            expect(result.reason).toContain("blank");
        });
    });
});
