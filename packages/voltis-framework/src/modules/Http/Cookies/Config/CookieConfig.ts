import type { CookieSameSite } from "#voltis/modules/Http/Cookies/Enums/CookieSameSite";

/**
 * The optional `cookies` block of `config/http.ts` — read as `http.cookies.*`.
 *
 * The block is OPTIONAL: when absent, every value falls back to a secure
 * default (see {@link DEFAULT_COOKIE_MAX_BYTES} and `CookieManager`'s default
 * resolution). It nests under the already-required `config/http.ts`, so adding
 * cookie support does not introduce a new required boot file.
 *
 * Defaults are secure-by-default: cookies are encrypted, `HttpOnly`,
 * `SameSite=Lax`, and `Secure` in production.
 */
export type HttpCookieConfigShape = {
    /**
     * Encrypt every cookie by default. When `true` (the default), a cookie
     * with the default `Auto` protection is AEAD-encrypted unless its name is
     * in {@link except}. When `false`, every cookie is written plain, and
     * `request.cookie()` reads every cookie back as it arrived: a cookie that
     * asks for `.encrypted()` or `.signed()` is written plain too, with a
     * warning, since its protected value would otherwise be read back
     * unchecked.
     */
    readonly encrypt?: boolean;

    /**
     * Cookie names that must NOT be encrypted — written plain even under the
     * default `Auto` protection, and read back by `request.cookie()` as they
     * arrived. It is for a cookie something other than the application's
     * server writes and the server reads, such as a visitor's consent choice
     * that a script in the page keeps in `document.cookie`. The list wins
     * over a cookie's own mode: an excepted name that asks for `.encrypted()`
     * or `.signed()` is written plain, with a warning, because
     * `request.cookie()` returns an excepted cookie as it arrived.
     */
    readonly except?: readonly string[];

    /**
     * Default attributes applied to every cookie that does not set them
     * explicitly. Per-cookie builder calls always win over these.
     */
    readonly defaults?: {
        readonly httpOnly?: boolean;
        /**
         * `true` / `false` to pin it, or `"auto"` (the default) to set
         * `Secure` only in production (`app.environment === "production"`).
         */
        readonly secure?: boolean | "auto";
        readonly sameSite?: CookieSameSite;
        readonly path?: string;
        readonly domain?: string;
        readonly partitioned?: boolean;
    };

    /**
     * Per-cookie byte budget, measured over the whole serialised `Set-Cookie`
     * value (name + value + attributes). Defaults to {@link DEFAULT_COOKIE_MAX_BYTES}
     * (4096) — the threshold browsers cap at.
     */
    readonly maxBytes?: number;

    /**
     * What to do when a cookie exceeds {@link maxBytes}: `"throw"` (the
     * default — fail loud) or `"warn"` (log and emit anyway, letting the
     * browser decide). Both log at the appropriate level.
     */
    readonly onOversize?: "warn" | "throw";
};

/**
 * Default per-cookie byte budget — the ~4096-byte ceiling browsers enforce
 * (rfc6265bis §6.1, "at least 4096 bytes ... name, value, and attributes").
 */
export const DEFAULT_COOKIE_MAX_BYTES: number = 4096;

/**
 * Fully-resolved cookie defaults — every value concrete (the `secure: "auto"`
 * choice has been collapsed to a boolean against the app environment).
 */
export type ResolvedCookieDefaults = {
    readonly httpOnly: boolean;
    readonly secure: boolean;
    readonly sameSite: CookieSameSite;
    readonly path: string;
    readonly domain: string | undefined;
    readonly partitioned: boolean;
};

/**
 * The internal, fully-resolved cookie configuration the `CookieManager` holds
 * — no optionals, the exception list as a `Set` for O(1) membership, and a
 * `cryptoEnabled` flag that is `false` only for the headless plaintext
 * fallback (no encryption module booted).
 */
export type ResolvedCookieConfig = {
    readonly encrypt: boolean;
    readonly except: ReadonlySet<string>;
    readonly defaults: ResolvedCookieDefaults;
    readonly maxBytes: number;
    readonly onOversize: "warn" | "throw";
    readonly cryptoEnabled: boolean;
};
