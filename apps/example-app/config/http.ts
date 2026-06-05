import { env } from 'voltis/config';
import type { HttpConfigShape } from 'voltis/http';

export const httpConfig: HttpConfigShape = {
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
};
