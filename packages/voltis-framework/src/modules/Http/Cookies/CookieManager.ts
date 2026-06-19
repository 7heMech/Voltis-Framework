import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { Context } from "@voltis/modules/Http/Context";
import type { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import {
    DEFAULT_COOKIE_MAX_BYTES,
    type HttpCookieConfigShape,
    type ResolvedCookieConfig,
} from "@voltis/modules/Http/Cookies/Config/CookieConfig";
import { CookieProtection } from "@voltis/modules/Http/Cookies/Enums/CookieProtection";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import type { CookieResolver } from "@voltis/modules/Http/Cookies/CookieResolver";
import { CookieTooLargeError } from "@voltis/modules/Http/Cookies/Errors/CookieTooLargeError";
import { InvalidCookieAttributesError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookieAttributesError";
import { InvalidCookiePrefixError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookiePrefixError";
import { SetCookieSerializer, type ResolvedSetCookieAttributes } from "@voltis/modules/Http/Cookies/SetCookieSerializer";

/**
 * Owns cookie encryption / signing policy and the outbound flush. One
 * instance is a framework singleton (built by `HttpFrameworkModule` from
 * `http.cookies.*`); the kernel calls {@link flush} at response finalisation,
 * and the request uses it as its inbound {@link CookieResolver}.
 *
 * The value protection model (encrypt-by-default with a plaintext exception
 * list) is resolved from config:
 *
 *   - Inbound `resolve(name, raw)` — a name in the `except` list (or any name
 *     when `encrypt` is off) is returned raw; otherwise it is decrypted under
 *     the cookie purpose, bound to the cookie name as AAD. A failed decrypt
 *     resolves to `undefined` (absent), never a throw.
 *   - Outbound `flush` — each queued cookie's value is protected per its
 *     effective mode (Auto → except/encrypted; or an explicit
 *     `.encrypted()` / `.signed()` / `.plain()`), the policy defaults are
 *     merged, the attributes are validated (SameSite/None, `__Host-` /
 *     `__Secure-` prefixes, Partitioned), the size budget is enforced, and one
 *     `Set-Cookie` header is appended per cookie.
 *
 * The cookie NAME is bound as AAD on both encrypt and sign, so a value cannot
 * be lifted from one cookie name and replayed under another.
 */
export class CookieManager implements CookieResolver
{
    public static readonly displayName: string = "CookieManager";

    // HKDF purpose isolating cookie keys from every other Lockbox use.
    private static readonly ENCRYPTION_PURPOSE: string = "voltis.http.cookie";

    private static readonly HOST_PREFIX: string = "__Host-";
    private static readonly SECURE_PREFIX: string = "__Secure-";

    public constructor(private readonly config: ResolvedCookieConfig)
    {
    }

    /**
     * Build the production manager from the (optional) `http.cookies` block.
     * `secure: "auto"` collapses to `isProduction`; every other value falls
     * back to its secure default.
     */
    public static fromConfig(cookieConfig: HttpCookieConfigShape | undefined, isProduction: boolean): CookieManager
    {
        const defaults = cookieConfig?.defaults;
        const secureSetting = defaults?.secure ?? "auto";

        return new CookieManager({
            encrypt:    cookieConfig?.encrypt ?? true,
            except:     new Set(cookieConfig?.except ?? []),
            defaults: {
                httpOnly:    defaults?.httpOnly ?? true,
                secure:      secureSetting === "auto" ? isProduction : secureSetting,
                sameSite:    defaults?.sameSite ?? CookieSameSite.Lax,
                path:        defaults?.path ?? "/",
                domain:      defaults?.domain,
                partitioned: defaults?.partitioned ?? false,
            },
            maxBytes:      cookieConfig?.maxBytes ?? DEFAULT_COOKIE_MAX_BYTES,
            onOversize:    cookieConfig?.onOversize ?? "throw",
            cryptoEnabled: true,
        });
    }

    /**
     * The headless / test fallback — no crypto. Reads return raw values, signed
     * reads report absent, and the flush writes every cookie plain. Used when
     * no `CookieManager` is registered (a kernel booted without
     * `HttpFrameworkModule`), mirroring `ForwardedHeaderResolver.disabled()`.
     */
    public static plaintext(): CookieManager
    {
        return new CookieManager({
            encrypt:    false,
            except:     new Set<string>(),
            defaults: {
                httpOnly:    true,
                secure:      false,
                sameSite:    CookieSameSite.Lax,
                path:        "/",
                domain:      undefined,
                partitioned: false,
            },
            maxBytes:      DEFAULT_COOKIE_MAX_BYTES,
            onOversize:    "warn",
            cryptoEnabled: false,
        });
    }

    // -------------------------------------------------------------
    // Inbound — CookieResolver
    // -------------------------------------------------------------

    public async resolve(name: string, rawValue: string): Promise<string | undefined>
    {
        if (this.isPlaintextName(name) === true)
        {
            return rawValue;
        }

        const result = await Lockbox.forPurpose(CookieManager.ENCRYPTION_PURPOSE).tryDecrypt(rawValue, { aad: name });

        return result.ok === true ? result.value : undefined;
    }

    public resolveSigned(name: string, rawValue: string): Promise<string | undefined>
    {
        if (this.config.cryptoEnabled === false)
        {
            return Promise.resolve(undefined);
        }

        const result = Lockbox.forPurpose(CookieManager.ENCRYPTION_PURPOSE).tryVerify(rawValue, { aad: name });

        return Promise.resolve(result.ok === true ? result.value : undefined);
    }

    // -------------------------------------------------------------
    // Outbound — flush the queue onto the response
    // -------------------------------------------------------------

    public async flush(context: Context): Promise<void>
    {
        const queued = context.response.queuedCookies();

        if (queued.length === 0)
        {
            return;
        }

        // Build (and validate) every header BEFORE appending any, so a failure
        // on the third cookie never leaves the first two half-written on the
        // response — the caller's catch can render a clean error.
        const serialisedHeaders: string[] = [];

        for (const cookie of queued)
        {
            const attributes = this.resolveAttributes(cookie);
            this.validateResolvedAttributes(cookie.name, attributes);

            const wireValue = await this.protectValue(cookie);
            const setCookieHeader = SetCookieSerializer.serialize(cookie.name, wireValue, attributes);
            this.enforceSizeBudget(cookie.name, setCookieHeader);

            serialisedHeaders.push(setCookieHeader);
        }

        for (const header of serialisedHeaders)
        {
            context.response.appendHeader("Set-Cookie", header);
        }
    }

    private isPlaintextName(name: string): boolean
    {
        if (this.config.cryptoEnabled === false || this.config.encrypt === false)
        {
            return true;
        }

        return this.config.except.has(name);
    }

    private async protectValue(cookie: Cookie): Promise<string>
    {
        const mode = this.effectiveProtection(cookie);

        if (mode === CookieProtection.Encrypted)
        {
            return await Lockbox.forPurpose(CookieManager.ENCRYPTION_PURPOSE).encrypt(cookie.value, { aad: cookie.name });
        }

        if (mode === CookieProtection.Signed)
        {
            return Lockbox.forPurpose(CookieManager.ENCRYPTION_PURPOSE).sign(cookie.value, { aad: cookie.name });
        }

        return cookie.value;
    }

    private effectiveProtection(cookie: Cookie): CookieProtection
    {
        if (cookie.protection !== CookieProtection.Auto)
        {
            // An explicit mode wins — except in the no-crypto fallback, where an
            // encrypted/signed request cannot be honoured and degrades to plain
            // with a warning (real boots always have encryption available).
            if (this.config.cryptoEnabled === false && cookie.protection !== CookieProtection.Plain)
            {
                log().channel("HTTP").warn(
                    `Cookie '${cookie.name}' requested ${cookie.protection} protection but no encryption is ` +
                    `configured; writing it plain.`
                );

                return CookieProtection.Plain;
            }

            return cookie.protection;
        }

        return this.isPlaintextName(cookie.name) === true ? CookieProtection.Plain : CookieProtection.Encrypted;
    }

    private resolveAttributes(cookie: Cookie): ResolvedSetCookieAttributes
    {
        const attributes = cookie.attributes;
        const defaults = this.config.defaults;

        return {
            domain:      attributes.domain ?? defaults.domain,
            path:        attributes.path ?? defaults.path,
            expires:     attributes.expires,
            maxAge:      attributes.maxAge,
            secure:      attributes.secure ?? defaults.secure,
            httpOnly:    attributes.httpOnly ?? defaults.httpOnly,
            sameSite:    attributes.sameSite ?? defaults.sameSite,
            partitioned: attributes.partitioned ?? defaults.partitioned,
        };
    }

    private validateResolvedAttributes(name: string, attributes: ResolvedSetCookieAttributes): void
    {
        if (attributes.sameSite === CookieSameSite.None && attributes.secure === false)
        {
            throw new InvalidCookieAttributesError(
                name,
                "SameSite=None requires Secure. Set .secure() on the cookie or choose Lax/Strict."
            );
        }

        if (attributes.partitioned === true && attributes.secure === false)
        {
            throw new InvalidCookieAttributesError(name, "Partitioned (CHIPS) cookies require Secure.");
        }

        if (name.startsWith(CookieManager.HOST_PREFIX) === true)
        {
            if (attributes.secure === false)
            {
                throw new InvalidCookiePrefixError(name, "the __Host- prefix requires Secure.");
            }

            if (attributes.path !== "/")
            {
                throw new InvalidCookiePrefixError(name, "the __Host- prefix requires Path=/.");
            }

            if (attributes.domain !== undefined)
            {
                throw new InvalidCookiePrefixError(name, "the __Host- prefix forbids a Domain attribute.");
            }

            return;
        }

        if (name.startsWith(CookieManager.SECURE_PREFIX) === true && attributes.secure === false)
        {
            throw new InvalidCookiePrefixError(name, "the __Secure- prefix requires Secure.");
        }
    }

    private enforceSizeBudget(name: string, serialisedHeader: string): void
    {
        const byteLength = Buffer.byteLength(serialisedHeader, "utf8");

        if (byteLength <= this.config.maxBytes)
        {
            return;
        }

        if (this.config.onOversize === "throw")
        {
            throw new CookieTooLargeError(name, byteLength, this.config.maxBytes);
        }

        log().channel("HTTP").warn(
            `Cookie '${name}' serialises to ${byteLength} bytes, exceeding the ${this.config.maxBytes}-byte ` +
            `budget; the browser may silently drop it.`
        );
    }
}
