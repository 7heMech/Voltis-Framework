import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * An object's primary key as the unit of work records it: the key's
 * cells by column property name, and their normalised form, which keys
 * the identity map and lets a key read as a string meet the same key
 * read as a number. The cells are an independent deep snapshot: editing
 * an object's arrays, documents, bytes or dates never changes the key
 * a write uses to find its stored row.
 */
export type RecordedKey = {
    readonly cells: { readonly [columnPropertyName: string]: DatabaseValue };
    readonly normalised: string;
};
