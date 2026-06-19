/**
 * The inbound read surface a request needs: turn a raw cookie value (as parsed
 * from the `Cookie` header) into its resolved plaintext, or `undefined` when
 * it cannot be resolved.
 *
 * A failed decrypt / verify always resolves to `undefined` (the cookie is
 * treated as absent) — never a throw. This is what keeps key rotation and
 * attacker-supplied garbage from 500ing the app or logging users out.
 *
 * `CookieManager` is the production implementation; `PlainCookieResolver` is
 * the no-crypto null-object used when a request is built outside a full boot.
 */
export interface CookieResolver
{
    /**
     * Resolve a cookie read via the default policy: a name in the plaintext
     * exception list (or any name when encryption is disabled) returns its raw
     * value; otherwise the value is decrypted. A failed decrypt → `undefined`.
     */
    resolve(name: string, rawValue: string): Promise<string | undefined>;

    /**
     * Resolve a signed cookie: verify the MAC and return the readable value,
     * or `undefined` when verification fails.
     */
    resolveSigned(name: string, rawValue: string): Promise<string | undefined>;
}
