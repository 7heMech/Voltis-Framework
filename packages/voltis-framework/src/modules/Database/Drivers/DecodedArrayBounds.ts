import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The server's text for each decoded array whose bounds a JavaScript
 * array cannot hold. PostgreSQL writes an array's dimensions out only
 * when a lower bound is not 1 — `'[0:0]={owner}'`, which prepending an
 * element makes — and decodes it to the same elements as `'{owner}'`,
 * though array equality compares the bounds too, so the two are
 * different values and can be two rows' keys. A driver records the
 * text it decoded such an array from; the ORM reads it to tell two
 * stored keys apart and binds it to find a stored row again, never
 * the elements alone.
 *
 * The text is held weakly by the array. A copy has it only when the
 * ORM makes one for its own records, which nothing edits; the array
 * the driver decoded can be edited in place once its row is handed
 * out, and keeps its text. So a key is read off a row before the row
 * is handed on, a relation load reads a tracked object's arrays
 * through its record, and a finder's argument is never read for one.
 * Outside any request scope a relation load reads the rows it is given
 * as they are, so there an array edited in place is still sent as the
 * text it was read with.
 */
export class DecodedArrayBounds
{
    public static readonly displayName: string = "DecodedArrayBounds";

    /** One `[lower:upper]` per dimension, then `=`, as `array_out` writes them. */
    private static readonly DIMENSIONS_PREFIX: RegExp = /^(?:\[-?\d+:-?\d+\])+=/;

    private static readonly serverTexts: WeakMap<object, string> = new WeakMap();

    /** Records `serverText` for `decodedValue` when it is an array the text gives explicit bounds. */
    public static record(decodedValue: unknown, serverText: string): void
    {
        if (Array.isArray(decodedValue) && DecodedArrayBounds.DIMENSIONS_PREFIX.test(serverText))
        {
            DecodedArrayBounds.serverTexts.set(decodedValue, serverText);
        }
    }

    /** The server's text for an array with explicit bounds, or `null` for any other cell. */
    public static serverTextOf(cell: unknown): string | null
    {
        return typeof cell === "object" && cell !== null ? DecodedArrayBounds.serverTexts.get(cell) ?? null : null;
    }

    /**
     * The value to bind to send `cell` to the server as it was stored:
     * the server's text for an array with explicit bounds, which the
     * server reads back as that array, and `cell` itself otherwise.
     */
    public static boundFormOf(cell: DatabaseValue): DatabaseValue
    {
        return DecodedArrayBounds.serverTextOf(cell) ?? cell;
    }

    /** Gives `copy` the text `original` has, when it has one. */
    public static carry(original: object, copy: object): void
    {
        const serverText = DecodedArrayBounds.serverTexts.get(original);

        if (serverText !== undefined)
        {
            DecodedArrayBounds.serverTexts.set(copy, serverText);
        }
    }
}
