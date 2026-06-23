import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { Context } from "@voltis/modules/Http/Context";
import type { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import {
    DEFAULT_COOKIE_MAX_BYTES,
    type HttpCookieConfigShape,
    type ResolvedCookieConfig,
} from "@voltis/modules/Http/Cookies/Config/CookieConfig";
import { CookiePrefix } from "@voltis/modules/Http/Cookies/CookiePrefix";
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
 *     `.encrypted()` / `.signed()` / `.plain()`), with one override: a name on
 *     the `except` list is always written plain. The except list is
 *     authoritative — an explicit `.encrypted()` / `.signed()` on an excepted
 *     name is downgraded to plain with a warning, so the wire form always
 *     matches what the inbound leg reads back. The policy defaults are then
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
        if (cookie.protection === CookieProtection.Auto)
        {
            // Auto defers to policy: excepted (or no-crypto) names go plain, the
            // rest are encrypted.
            return this.isPlaintextName(cookie.name) === true ? CookieProtection.Plain : CookieProtection.Encrypted;
        }

        // An explicit .plain() is honoured as-is and never conflicts.
        if (cookie.protection === CookieProtection.Plain)
        {
            return CookieProtection.Plain;
        }

        // From here an explicit .encrypted() / .signed() was requested. It is
        // honoured only when the cookie can actually be read back in that form.
        // Two conditions make that impossible, and each resolves toward the
        // plaintext contract with a WARN rather than 500-ing the response or
        // shipping a value the read path would hand back unprotected:
        //
        //   1. No encryption is configured (the headless / no-crypto fallback).
        //   2. The name is on the plaintext `except` list. The except list is
        //      authoritative: inbound resolve() returns excepted names verbatim
        //      (it sees only the name, never the write-side mode), so an
        //      encrypted/signed value under an excepted name would never be
        //      decrypted/verified on read. Honouring the explicit mode here
        //      would ship a protected value that request.cookie() returns raw —
        //      the exact write/read asymmetry this guard removes.
        if (this.config.cryptoEnabled === false)
        {
            this.warnProtectionDowngrade(cookie, "no encryption is configured");
            return CookieProtection.Plain;
        }

        if (this.config.except.has(cookie.name) === true)
        {
            this.warnProtectionDowngrade(
                cookie,
                "its name is on the plaintext cookie exception list (http.cookies.except) and "
                + "excepted names are always read back verbatim"
            );
            return CookieProtection.Plain;
        }

        return cookie.protection;
    }

    /**
     * Log the HTTP-channel warning emitted when an explicit `.encrypted()` /
     * `.signed()` request cannot be honoured and the cookie is written plain
     * instead. `reason` is the clause naming why — the shared "writing it
     * plain" tail is what makes both downgrade paths greppable as one family.
     */
    private warnProtectionDowngrade(cookie: Cookie, reason: string): void
    {
        log().channel("HTTP").warn(
            `Cookie '${cookie.name}' requested ${cookie.protection} protection but ${reason}; writing it plain.`
        );
    }

    private resolveAttributes(cookie: Cookie): ResolvedSetCookieAttributes
    {
        const attributes = cookie.attributes;
        const defaults = this.config.defaults;

        // The __Host- prefix forbids a Domain and mandates Path=/, so the blanket
        // domain/path defaults must NOT be merged onto a __Host- cookie: a
        // configured `defaults.domain` (a normal subdomain-sharing choice) would
        // otherwise be inherited by every __Host- cookie that sets none of its
        // own, trip the prefix validator, and 500 at flush. The prefix constraint
        // wins over the convenience default — the default is dropped (with a warn,
        // below) rather than applied. An EXPLICIT domain / non-"/" path is left
        // untouched, so the validator still rejects that deliberate contradiction
        // loudly. `__Secure-` is unaffected: it permits a Domain and any path.
        const isHostScoped = CookiePrefix.isHostScoped(cookie.name);

        if (isHostScoped === true)
        {
            this.warnIfHostPrefixDefaultsSuppressed(cookie);
        }

        return {
            domain:      isHostScoped ? attributes.domain        : (attributes.domain ?? defaults.domain),
            path:        isHostScoped ? (attributes.path ?? "/") : (attributes.path ?? defaults.path),
            expires:     attributes.expires,
            maxAge:      attributes.maxAge,
            secure:      attributes.secure ?? defaults.secure,
            httpOnly:    attributes.httpOnly ?? defaults.httpOnly,
            sameSite:    attributes.sameSite ?? defaults.sameSite,
            partitioned: attributes.partitioned ?? defaults.partitioned,
        };
    }

    /**
     * Warn when a configured blanket default is suppressed for a `__Host-`
     * cookie — i.e. a `defaults.domain` is set but the cookie carries no domain,
     * or a non-`/` `defaults.path` is set but the cookie carries no path. Surfaces
     * that the default does not reach `__Host-` cookies (the prefix forbids a
     * Domain and pins Path=/) so the operator isn't surprised by its absence on
     * the wire. Silent when nothing was actually suppressed.
     */
    private warnIfHostPrefixDefaultsSuppressed(cookie: Cookie): void
    {
        const defaults = this.config.defaults;
        const suppressedDomain = cookie.attributes.domain === undefined && defaults.domain !== undefined;
        const suppressedPath = cookie.attributes.path === undefined && defaults.path !== "/";

        if (suppressedDomain === false && suppressedPath === false)
        {
            return;
        }

        log().channel("HTTP").warn(
            `Cookie '${cookie.name}' uses the __Host- prefix, so the configured cookie default `
            + `Domain/Path is not applied to it (the prefix forbids a Domain and requires Path=/); `
            + `writing it with no Domain and Path=/.`
        );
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

        if (CookiePrefix.isHostScoped(name) === true)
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

        if (CookiePrefix.isSecureScoped(name) === true && attributes.secure === false)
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
