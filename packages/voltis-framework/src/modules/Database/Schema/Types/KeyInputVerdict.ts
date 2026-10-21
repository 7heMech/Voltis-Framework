/**
 * What the server makes of a finder's key cell as input for its column:
 *
 * - `readable`: the server reads it as a value of the column's type;
 * - `unreadable`: the server would refuse it, or no column of the type
 *   can store it, so no row holds the key;
 * - `unjudged`: the judge does not model the column's type, or the
 *   cell's kind, so the cell is sent as given and the server decides.
 */
export type KeyInputVerdict = "readable" | "unreadable" | "unjudged";
