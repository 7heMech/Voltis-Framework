/**
 * Checks that a value is the path of a front-end file written from a
 * known folder: folder and file names joined by `/`, as in
 * `assets/main-4f2a9c.js` or `shared/resources/main.ts`.
 *
 * Such a path is joined to a folder's URL and written into a page, so
 * it is refused when it could lead a browser anywhere but inside that
 * folder: when it starts with `/`, names the folder above, or holds a
 * `?`, a `#`, a backslash or a control character.
 */
export class RelativeAssetPath
{
    public static readonly displayName: string = "RelativeAssetPath";

    // A path segment that means "this folder" or "the folder above",
    // written plainly or with the dots percent-encoded, which a browser
    // reads the same way.
    private static readonly DOT_SEGMENT: RegExp = /^(?:\.|%2e){1,2}$/i;

    public static isValid(candidate: unknown): candidate is string
    {
        if (typeof candidate !== "string" || candidate === "" || RelativeAssetPath.holdsControlCharacter(candidate))
        {
            return false;
        }

        if (candidate.includes("\\") || candidate.includes("?") || candidate.includes("#"))
        {
            return false;
        }

        // A path that starts or ends with "/", or holds "//", has an
        // empty segment, so the one check refuses all three.
        return candidate.split("/").every(
            (segment) => segment !== "" && RelativeAssetPath.DOT_SEGMENT.test(segment) === false
        );
    }

    /**
     * Whether text holds a C0 or C1 control character or DEL. Text that
     * holds one is refused wherever a name from a file on disk is kept,
     * so no such name can move a terminal's cursor or split a log line
     * when an error shows it.
     */
    public static holdsControlCharacter(text: string): boolean
    {
        for (let index = 0; index < text.length; index += 1)
        {
            const codeUnit = text.charCodeAt(index);

            if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f))
            {
                return true;
            }
        }

        return false;
    }
}
