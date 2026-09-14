declare const CursorBrand: unique symbol;

/**
 * An opaque keyset-pagination cursor: a string minted by `paginate()`
 * and accepted back by it, branded so a plain string cannot pose as
 * one at compile time. Whatever it encodes — encrypted, signed or
 * plain per `database.pagination.cursor` — is the codec's business;
 * userland only carries it between pages.
 */
export type Cursor = string & { readonly [CursorBrand]: "DatabaseCursor" };
