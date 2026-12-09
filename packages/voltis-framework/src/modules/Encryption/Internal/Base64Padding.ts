/**
 * The `=` padding at the end of base64 or base64url text. The decoders
 * compare their input with its re-encoded form, which carries no
 * padding, so they compare the input with its padding removed.
 *
 * The padding is removed by walking back from the end of the text, so
 * the time taken grows only with the text's length. `value.replace(/=+$/, "")`
 * gives the same result, but when a run of `=` is followed by another
 * character the regular expression retries the run from each of its
 * characters, so its time grows with the square of the run's length.
 * The decoders run on cookie values and signed URLs before anything
 * authenticates them, so with that pattern one request whose cookie is
 * sixteen thousand `=` followed by another character would hold the
 * event loop for over a tenth of a second.
 */
export class Base64Padding
{
    public static readonly displayName: string = "Base64Padding";

    private static readonly PADDING_CHARACTER: string = "=";

    /**
     * `value` without the `=` characters at its end. A `=` anywhere
     * else is kept, so text with padding in the middle still fails the
     * decoders' comparison.
     */
    public static stripFrom(value: string): string
    {
        let unpaddedLength = value.length;

        while (unpaddedLength > 0 && value[unpaddedLength - 1] === Base64Padding.PADDING_CHARACTER)
        {
            unpaddedLength -= 1;
        }

        return value.slice(0, unpaddedLength);
    }
}
