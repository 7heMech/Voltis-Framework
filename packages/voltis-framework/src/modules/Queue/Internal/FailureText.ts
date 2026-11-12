/**
 * Makes an error's text safe to store. An error message can hold a lone
 * surrogate, which has no UTF-8 form, so the query builder refuses to bind
 * it, or a NUL, which Postgres text refuses, or be any length, and a job
 * must never get stuck because its failure could not be recorded.
 */
export class FailureText
{
    public static readonly displayName: string = "FailureText";

    /** What one stored piece of failure text may take, in UTF-8 bytes. */
    public static readonly MAXIMUM_BYTES: number = 1024 * 1024;

    private static readonly TRUNCATION_NOTE: string = " … (truncated)";

    public static prepare(text: string): string
    {
        const storableText = text.toWellFormed().replaceAll("\u0000", "");

        if (Buffer.byteLength(storableText, "utf8") <= FailureText.MAXIMUM_BYTES)
        {
            return storableText;
        }

        const noteBytes = Buffer.byteLength(FailureText.TRUNCATION_NOTE, "utf8");
        const budget = new Uint8Array(FailureText.MAXIMUM_BYTES - noteBytes);

        // encodeInto() stops before a code point that would not fit whole.
        const { read: keptCodeUnits } = new TextEncoder().encodeInto(storableText, budget);

        return storableText.slice(0, keptCodeUnits) + FailureText.TRUNCATION_NOTE;
    }
}
