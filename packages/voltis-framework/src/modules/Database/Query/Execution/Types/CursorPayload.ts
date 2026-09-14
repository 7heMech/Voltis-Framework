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

/** Which side of the boundary row the cursor was minted for — the option it is passed back through. */
export type CursorDirection = "after" | "before";

/**
 * A boundary as a cursor carries it: the boundary row's ordering
 * values, the side to walk, and whether the boundary row itself is
 * included — `true` only for the cursor an EMPTY page hands back, so
 * the caller can return to the row it arrived past.
 */
export type EncodedCursorBoundary = {
    readonly cells: readonly EncodedCell[];
    readonly direction: CursorDirection;
    readonly inclusive: boolean;
};

/**
 * What a cursor encodes: the boundary, and the fingerprint of the
 * query shape it belongs to (also bound in as AAD in the protected
 * modes, so a cursor can never be replayed against a differently
 * shaped query).
 */
export type CursorPayload = EncodedCursorBoundary & {
    readonly version: 1;
    readonly fingerprint: string;
};
