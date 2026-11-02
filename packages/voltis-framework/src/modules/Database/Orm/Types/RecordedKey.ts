import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * An object's primary key as the unit of work records it: the key's
 * cells by column property name, and their normalised form, which keys
 * the identity map under each column's SQL equality rules. JSON
 * primitives stay typed; equivalent integer, UUID and binary spellings
 * meet. The cells are an independent deep snapshot: editing
 * an object's arrays, documents, bytes or dates never changes the key
 * a write uses to find its stored row.
 */
export type RecordedKey = {
    /**
     * The cells as a write binds them to find the stored row: a cell the
     * driver could not decode whole is in its exact form
     * (`StoredCellForm`) — an array with explicit bounds as the server's
     * text, a JSON document with its stripped keys — since what the
     * decoded cell holds names another value.
     */
    readonly cells: { readonly [columnPropertyName: string]: DatabaseValue };

    /**
     * The cells as an object holds them, which a key-change check
     * compares with: the same as `cells`, except for a cell the driver
     * could not decode whole, which is as decoded.
     */
    readonly heldCells: { readonly [columnPropertyName: string]: DatabaseValue };

    readonly normalised: string;
};
