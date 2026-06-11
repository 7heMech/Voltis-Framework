import { env } from 'voltis/config';
import { ByteSize } from 'voltis/utilities';
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
    // Maximum request body size in bytes (default 16 MiB) — the framework's
    // request-body cap and the only required value in this file. Oversized
    // bodies are rejected with 413 Payload Too Large before handlers or
    // validation run. Routes may override with .maxBodySize(...) (stricter
    // or larger); the Bun transport ceiling is raised to the largest route
    // override at boot.
    maxBodySize: env<number>('HTTP_MAX_BODY_SIZE', ByteSize.mebibytes(16)),

    // '' (default) => direct-connection mode: no proxies trusted, forwarded
    // headers ignored, clientIp == the raw socket peer. A comma-separated
    // list of IPs/CIDRs (e.g. '10.0.0.0/8,192.168.1.1') trusts those
    // proxies; '*' trusts the direct peer (use ONLY when the app is
    // network-isolated so nothing but your load balancer can connect).
    trustedProxies: env<string>('TRUSTED_PROXIES', ''),

    // '' => honour all four (for, proto, host, port) once a proxy is
    // trusted. Restrict (e.g. 'for,proto') for chained/partial-edge
    // topologies where a downstream hop must not inject a host or port.
    trustedHeaders: env<string>('TRUSTED_PROXY_HEADERS', ''),

    // Host-injection / open-redirect hardening. '' (default) disables the
    // trusted-host firewall. A comma-separated allowlist (e.g.
    // 'example.com,*.example.com') validates every request's effective Host
    // (direct or via X-Forwarded-Host) and rejects a non-matching host with
    // 400. '*.example.com' matches any subdomain, but not the apex.
    trustedHosts: env<string>('TRUSTED_HOSTS', ''),

    // true => honour the RFC 7239 `Forwarded` header instead of the legacy
    // X-Forwarded-* family. The edge proxy must then send Forwarded AND
    // strip X-Forwarded-* — a request carrying both is rejected with 400.
    useForwardedHeader: env<boolean>('TRUSTED_PROXY_FORWARDED', false),

    // true => honour a trusted proxy's X-Forwarded-Prefix as the external
    // base path, prepended to request.url.full() / request.url.basePath.
    // Never affects routing or request.path (the proxy strips it first).
    useForwardedPrefix: env<boolean>('TRUSTED_PROXY_PREFIX', false),

    // true => fall back to nginx's X-Real-IP for the client IP when
    // X-Forwarded-For is absent. X-Forwarded-For always wins when present.
    useRealIpFallback: env<boolean>('TRUSTED_PROXY_REAL_IP', false),

    // 0 (default) => unlimited. > 0 caps how many X-Forwarded-For / `for`
    // hops are considered, ignoring excess client-side padding (DoS guard).
    maxForwardedForHops: env<number>('TRUSTED_PROXY_MAX_HOPS', 0),
};
