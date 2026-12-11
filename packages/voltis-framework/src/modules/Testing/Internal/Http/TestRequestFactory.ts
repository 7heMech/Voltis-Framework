import { Context } from "#voltis/modules/Http/Context";
import type { ContextOptions } from "#voltis/modules/Http/Context";
import { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import type { RequestConnectionOptions } from "#voltis/modules/Http/HttpRequest";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { TrustedProxyConfiguration } from "#voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";

/**
 * Test factories for {@link HttpRequest} / {@link Context}.
 *
 * The framework requires a {@link BracketKeyExpander} on every request — input expansion is core
 * request handling, wired by the server in production (`SystemKernel` → `ServerManager` →
 * `HttpServer` → `Context.create`). These factories supply an engine-default expander so tests
 * honour that required contract without re-stating it at every construction site. Pass
 * `inputExpander` in `options` to exercise custom limits.
 */
export const defaultTestExpander: BracketKeyExpander = new BracketKeyExpander();

export function testRequest(
    bunRequest: Request,
    options: Partial<RequestConnectionOptions> = {}
): HttpRequest
{
    return HttpRequest.fromBunRequest(bunRequest, {
        ...options,
        inputExpander: options.inputExpander ?? defaultTestExpander,
    });
}

/**
 * The peer and the range {@link testRequestBehindTrustedProxy} trusts —
 * a load balancer on a private subnet.
 */
export const TRUSTED_PROXY_PEER_IP: string = "10.0.0.7";
export const TRUSTED_PROXY_RANGE: string = "10.0.0.0/8";

/**
 * A request as a trusted reverse proxy forwards it. The peer defaults to
 * {@link TRUSTED_PROXY_PEER_IP}, inside the trusted {@link TRUSTED_PROXY_RANGE},
 * and the resolver honours `X-Forwarded-Prefix`, so the `X-Forwarded-Proto` /
 * `Host` / `Port` / `Prefix` headers set on `bunRequest` become the effective
 * origin and base path — what URL generation must see behind a load balancer.
 * Override `remoteIp` with an address outside the range to present the same
 * headers from an UNTRUSTED peer, which the resolver must ignore. The resolution
 * matrix itself lives in the resolver's own suite; this factory lets a test
 * state the forwarded facts as headers and nothing else.
 */
export function testRequestBehindTrustedProxy(
    bunRequest: Request,
    options: Partial<RequestConnectionOptions> = {}
): HttpRequest
{
    return testRequest(bunRequest, {
        remoteIp: TRUSTED_PROXY_PEER_IP,
        trustedProxyResolver: new ForwardedHeaderResolver(
            TrustedProxyConfiguration.fromConfig({ trustedProxies: TRUSTED_PROXY_RANGE, useForwardedPrefix: true })
        ),
        ...options,
    });
}

export function testContext(
    bunRequest: Request,
    options: Partial<ContextOptions> = {}
): Context
{
    return Context.create(bunRequest, {
        ...options,
        inputExpander: options.inputExpander ?? defaultTestExpander,
    });
}
