import { CookieError } from "@voltis/modules/Http/Cookies/Errors/CookieError";

/**
 * Thrown (in the default `onOversize: "throw"` posture) when a serialised
 * cookie exceeds the configured per-cookie byte budget — measured over the
 * whole `Set-Cookie` value (name + value + attributes), the figure browsers
 * cap at ~4096 bytes.
 *
 * Encryption inflates payloads (~1.4× plus a fixed envelope overhead), so a
 * value comfortable in plaintext can blow the limit once encrypted. Failing
 * loud here beats letting the browser silently drop an over-budget cookie,
 * which surfaces much later as a baffling "my cookie isn't being set" bug.
 */
export class CookieTooLargeError extends CookieError
{
    public static override readonly displayName: string = "CookieTooLargeError";

    public override readonly code = "cookie-too-large" as const;
    public readonly cookieName: string;
    public readonly byteLength: number;
    public readonly maxBytes: number;

    public constructor(cookieName: string, byteLength: number, maxBytes: number, options?: { cause?: unknown })
    {
        super(
            `Cookie '${cookieName}' serialises to ${byteLength} bytes, exceeding the ${maxBytes}-byte limit. ` +
            `Encryption inflates payloads (~1.4× plus envelope overhead), so a value comfortable in plaintext ` +
            `can blow the limit once encrypted. Shrink the value, store a server-side reference instead, ` +
            `or raise 'http.cookies.maxBytes'.`,
            options
        );
        this.name = "CookieTooLargeError";
        this.cookieName = cookieName;
        this.byteLength = byteLength;
        this.maxBytes = maxBytes;
    }
}
