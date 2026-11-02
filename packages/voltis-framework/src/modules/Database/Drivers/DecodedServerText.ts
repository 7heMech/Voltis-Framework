/**
 * The server's text for each decoded value that does not hold all the
 * server stores, so two stored values can decode to one: an array
 * whose lower bounds are not 1, which a JavaScript array cannot hold
 * (`'[0:0]={owner}'` decodes to the elements of `'{owner}'`), and a
 * JSON document, or an array of them, the decoder stripped a
 * prototype-pollution key from (`{"scope": "safe", "__proto__": …}`
 * decodes to `{"scope": "safe"}`). A driver records the text it decoded
 * such a value from; the ORM reads it to tell two stored keys apart
 * and to send the stored value to find its row again, never what the
 * decoded value holds.
 *
 * The text is held weakly by the value. A copy has it only when the
 * ORM makes one for its own records, which nothing edits; the value
 * the driver decoded can be edited in place once its row is handed
 * out, and keeps its text. So a key is read off a row before the row
 * is handed on, a relation load reads a tracked object's cells
 * through its record, and a finder's argument is never read for one.
 * Outside any request scope a relation load reads the rows it is given
 * as they are, so there a value edited in place is still sent as the
 * text it was read with.
 */
export class DecodedServerText
{
    public static readonly displayName: string = "DecodedServerText";

    private static readonly serverTexts: WeakMap<object, string> = new WeakMap();

    /** Records `serverText`, which `decodedValue` does not hold whole. */
    public static record(decodedValue: object, serverText: string): void
    {
        DecodedServerText.serverTexts.set(decodedValue, serverText);
    }

    /** The server's text for a value the driver could not decode whole, or `null` for any other cell. */
    public static serverTextOf(cell: unknown): string | null
    {
        return typeof cell === "object" && cell !== null ? DecodedServerText.serverTexts.get(cell) ?? null : null;
    }

    /** Gives `copy` the text `original` has, when it has one. */
    public static carry(original: object, copy: object): void
    {
        const serverText = DecodedServerText.serverTexts.get(original);

        if (serverText !== undefined)
        {
            DecodedServerText.serverTexts.set(copy, serverText);
        }
    }
}
