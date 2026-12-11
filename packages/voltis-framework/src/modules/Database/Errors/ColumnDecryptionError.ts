import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * A cell of an encrypted column could not be decrypted while a row was
 * being assembled: the stored token is malformed or tampered with, it
 * was encrypted under a key this application no longer holds, or it
 * belongs to another column's purpose; two edge cases land here too
 * — a cell that is not text at all (never written through the
 * column's cipher; no `cause`), and a JSON column whose plaintext
 * does not parse (the parse failure as `cause`). The read fails as a
 * whole — a silent `null` would hide corruption or a missing key
 * behind an absent value. Names the column path, never the cell.
 */
export class ColumnDecryptionError extends DatabaseError
{
    public static override readonly displayName: string = "ColumnDecryptionError";

    public override readonly code = "database-column-decryption-failed" as const;
    public readonly column: string;

    public constructor(column: string, options?: { cause?: unknown })
    {
        super(
            `The value in encrypted column '${column}' could not be decrypted: the stored token is invalid or tampered ` +
            `with, was encrypted under a key this application no longer holds, or belongs to another column's purpose ` +
            `(values withheld by Voltis).`,
            options
        );
        this.name = "ColumnDecryptionError";
        this.column = column;
    }
}
