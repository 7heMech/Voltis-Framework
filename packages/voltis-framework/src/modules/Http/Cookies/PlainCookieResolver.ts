import type { CookieResolver } from "@voltis/modules/Http/Cookies/CookieResolver";

/**
 * The no-crypto cookie resolver used when an `HttpRequest` is constructed
 * outside a full framework boot — a unit test building a request directly, or
 * a headless kernel with no encryption module wired.
 *
 * `resolve` returns the raw value unchanged (cookies are assumed plaintext in
 * such contexts); `resolveSigned` cannot verify a MAC without a key, so it
 * reports the cookie absent. Mirrors `ForwardedHeaderResolver.disabled()` as
 * the safe null-object default threaded by `RequestConnectionOptions`.
 */
export class PlainCookieResolver implements CookieResolver
{
    public static readonly displayName: string = "PlainCookieResolver";

    private static readonly sharedInstance: PlainCookieResolver = new PlainCookieResolver();

    public static instance(): PlainCookieResolver
    {
        return PlainCookieResolver.sharedInstance;
    }

    public resolve(_name: string, rawValue: string): Promise<string | undefined>
    {
        return Promise.resolve(rawValue);
    }

    public resolveSigned(_name: string, _rawValue: string): Promise<string | undefined>
    {
        return Promise.resolve(undefined);
    }
}
