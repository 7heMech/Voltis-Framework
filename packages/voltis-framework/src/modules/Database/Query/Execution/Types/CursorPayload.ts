/**
 * One ordering value inside a cursor, tagged by kind so it round-trips
 * as the value it was: the driver hands back `int8` as a string and a
 * `timestamptz` as an `Instant`, and the next page's comparison must
 * bind exactly that. Temporals travel as their ISO text.
 */
export type EncodedCell =
    | { readonly t: "null" }
    | { readonly t: "string"; readonly v: string }
    | { readonly t: "number"; readonly v: number }
    | { readonly t: "boolean"; readonly v: boolean }
    | { readonly t: "bigint"; readonly v: string }
    | { readonly t: "instant"; readonly v: string }
    | { readonly t: "date"; readonly v: string }
    | { readonly t: "datetime"; readonly v: string }
    | { readonly t: "time"; readonly v: string };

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
