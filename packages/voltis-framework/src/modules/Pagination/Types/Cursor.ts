declare const CursorBrand: unique symbol;

/**
 * An opaque keyset-pagination cursor: a string minted by the query
 * builder's `paginate()` and accepted back by it, branded so a plain
 * string cannot pose as one at compile time. Whatever it encodes —
 * encrypted, signed or plain per `database.pagination.cursor` — is the
 * Database codec's business; userland only carries it between pages.
 */
export type Cursor = string & { readonly [CursorBrand]: "PaginationCursor" };
