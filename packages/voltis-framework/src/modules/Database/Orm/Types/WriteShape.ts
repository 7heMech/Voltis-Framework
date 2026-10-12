import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * An object's column values as the unit of work writes them, keyed by
 * column property name: a row's writable declared columns, or what an
 * aggregate repository's `toRow()` returns. An encrypted column holds
 * its plaintext, which the builder encrypts on write.
 */
export type WriteShape = { readonly [columnPropertyName: string]: DatabaseValue };
