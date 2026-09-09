/**
 * One ordering value inside a cursor, tagged by kind so it round-trips
 * as the value it was: the driver hands back `int8` as a string, and
 * the next page's comparison must bind exactly that. A temporal key
 * never rides as a value — its boundary is projected as the server's
 * own text and travels as a string cell, so the walk keeps the
 * column's full precision rather than the datetime primitives'.
 */
export type EncodedCell =
    | { readonly t: "null" }
    | { readonly t: "string"; readonly v: string }
    | { readonly t: "number"; readonly v: number }
    | { readonly t: "boolean"; readonly v: boolean }
    | { readonly t: "bigint"; readonly v: string };

/** Which side of the boundary row the cursor was minted for. */
export type CursorDirection = "after" | "before";

/**
 * What a cursor encodes: the boundary row's ordering values, the
 * fingerprint of the ordering they belong to (also bound in as AAD in
 * the protected modes, so a cursor can never be replayed against a
 * differently ordered query), and the side it was minted for.
 */
export type CursorPayload = {
    readonly version: 1;
    readonly fingerprint: string;
    readonly direction: CursorDirection;
    readonly cells: readonly EncodedCell[];
};
