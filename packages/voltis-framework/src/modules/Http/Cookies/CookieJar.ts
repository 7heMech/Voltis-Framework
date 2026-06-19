import type { Cookie } from "@voltis/modules/Http/Cookies/Cookie";

/**
 * The per-request outbound cookie queue. App code anywhere in the request
 * lifecycle queues cookies here (via `response.cookie(...)`); the
 * `CookieManager` drains the queue at response finalisation and writes one
 * `Set-Cookie` header per cookie.
 *
 * Queuing is **last-write-wins** keyed by the cookie's identity
 * (name + path + domain) — the same triple a browser uses to decide whether
 * one `Set-Cookie` replaces another. Re-queuing `session` for the same
 * path/domain overwrites the earlier entry, so two conflicting `Set-Cookie`
 * headers for one identity are never emitted. Two cookies that share a name
 * but differ in path or domain are distinct and both survive.
 *
 * Lives as a field on `HttpResponse`; `HttpResponse.reset()` discards it so an
 * errored request emits none of the cookies its handler had queued.
 */
export class CookieJar
{
    public static readonly displayName: string = "CookieJar";

    private readonly cookies: Map<string, Cookie> = new Map<string, Cookie>();

    public queue(cookie: Cookie): void
    {
        this.cookies.set(CookieJar.identityKey(cookie), cookie);
    }

    public all(): readonly Cookie[]
    {
        return [...this.cookies.values()];
    }

    public get size(): number
    {
        return this.cookies.size;
    }

    // A JSON triple is the identity key — unambiguous (JSON quoting keeps the
    // segments from ever running together, which a plain delimiter cannot
    // guarantee since a path may contain almost any character) and free of
    // invisible separator bytes. Path / domain default to "" here (their
    // flush-time default is "/" / host-only), so two cookies that both leave
    // path and domain unset collide on the same identity and last-write-wins.
    private static identityKey(cookie: Cookie): string
    {
        return JSON.stringify([
            cookie.name,
            cookie.attributes.path ?? "",
            cookie.attributes.domain ?? "",
        ]);
    }
}
