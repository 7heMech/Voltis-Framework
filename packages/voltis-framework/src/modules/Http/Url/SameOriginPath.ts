/**
 * Coerces an arbitrary, possibly-hostile path into a safe SAME-ORIGIN relative
 * reference — one a browser can only ever resolve against the application's own
 * origin, never a foreign host.
 *
 * The hazard it closes is the open redirect (OWASP A01 / A10). A value such as
 * `//evil.com` is a *protocol-relative* URL, so `Location: //evil.com` or
 * `<a href="//evil.com">` silently sends the user to `https://evil.com`.
 * Browsers also normalise `\` to `/` and strip TAB / LF / CR from a URL before
 * parsing it, so `/\evil.com`, `\\evil.com`, `\/evil.com`, and
 * `/<TAB>/evil.com` are all equally dangerous. Any code that turns
 * caller-supplied input into a relative URL must pass it through here first —
 * `UrlGenerator` does so on every path it emits.
 *
 * The guarantee: the returned string, after the browser's own TAB/LF/CR
 * removal, always begins with a single `/` followed by a character that is
 * neither `/` nor `\` (or is exactly `/`). That is precisely a path-absolute,
 * same-origin reference — it cannot carry a scheme or an authority, so it
 * cannot leave the origin.
 *
 * It deliberately does NOT decide off-site policy: a caller that legitimately
 * redirects off-site uses an explicit escape hatch (`Redirector.away`), which
 * never routes through here.
 */
export class SameOriginPath
{
    public static readonly displayName: string = "SameOriginPath";

    // The three characters browsers remove from a URL anywhere they appear,
    // BEFORE parsing it (WHATWG URL Standard). Stripping them first means the
    // leading-slash analysis below sees exactly what the browser will see —
    // otherwise `/<TAB>/evil.com` would survive sanitisation only to collapse
    // back into the protocol-relative `//evil.com` once the browser parses it.
    private static readonly BROWSER_STRIPPED_CHARACTERS: RegExp = /[\t\n\r]/g;

    // A leading run of forward AND back slashes. Collapsing it to a single `/`
    // neutralises every network-path-reference form at once: `//`, `/\`, `\\`,
    // `\/`, and longer mixed runs.
    private static readonly LEADING_SLASH_RUN: RegExp = /^[/\\]+/;

    /**
     * Return `path` as a guaranteed same-origin, path-absolute reference. Safe
     * to call on already-safe input — a normal `/users/1` is returned unchanged.
     */
    public static coerce(path: string): string
    {
        const withoutStrippedCharacters = path.replace(SameOriginPath.BROWSER_STRIPPED_CHARACTERS, "");

        if (withoutStrippedCharacters.startsWith("/") === true || withoutStrippedCharacters.startsWith("\\") === true)
        {
            // Collapse the whole leading slash/backslash run down to one `/`.
            return withoutStrippedCharacters.replace(SameOriginPath.LEADING_SLASH_RUN, "/");
        }

        // No leading slash at all (`users/1`, `https://evil.com`, ``): prefixing
        // a single `/` makes it path-absolute and neutralises any scheme.
        return `/${withoutStrippedCharacters}`;
    }
}
