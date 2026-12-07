/**
 * Judges whether text is a path inside the application: the one rule
 * for every address the Auth module sends a browser to. The pages in
 * `config/auth.ts` are judged by it at boot, and the `next` path a
 * guest's redirect carries is judged when it is written into an address
 * and again when it is read back.
 *
 * A path that passes cannot lead a browser to another site:
 *
 *   - it begins with exactly one `/`, since a browser reads `//host` as
 *     another site's address;
 *   - it holds no backslash, which a browser reads as a `/`;
 *   - it holds no control character, since a browser removes a tab or a
 *     line break from an address before reading it, which would turn
 *     `/<tab>/host` into `//host`;
 *   - it is well-formed text of at most 2,048 bytes, which keeps the
 *     address it rides in within what servers accept.
 *
 * Nothing here reads the request's `Host` header, and no full URL ever
 * passes.
 */
export class LocalPathRule
{
    public static readonly displayName: string = "LocalPathRule";

    /** The longest path accepted, in UTF-8 bytes. */
    public static readonly MAXIMUM_BYTES: number = 2048;

    /** What a path must be, as a sentence for an error message. */
    public static readonly REQUIREMENT: string =
        "must be a path inside the app: text that begins with one '/', holds no backslash and no control character, " +
        `and is at most ${LocalPathRule.MAXIMUM_BYTES} bytes long.`;

    /** C0 controls, DEL and the C1 controls. */
    private static readonly CONTROL_CHARACTER_PATTERN: RegExp = /[\u0000-\u001F\u007F-\u009F]/u;

    /** Whether `candidate` is a path inside the application. */
    public static accepts(candidate: unknown): candidate is string
    {
        if (typeof candidate !== "string" || candidate.isWellFormed() === false)
        {
            return false;
        }

        if (candidate.startsWith("/") === false || candidate.startsWith("//"))
        {
            return false;
        }

        if (candidate.includes("\\") || LocalPathRule.CONTROL_CHARACTER_PATTERN.test(candidate))
        {
            return false;
        }

        return Buffer.byteLength(candidate, "utf8") <= LocalPathRule.MAXIMUM_BYTES;
    }
}
