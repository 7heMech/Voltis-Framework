/**
 * The result of reading a value given to the command: the value it was
 * read as, or the reason it was refused, written for the person who gave
 * it.
 */
export type Reading<ValueType> =
    | { readonly outcome: "accepted"; readonly value: ValueType }
    | { readonly outcome: "refused"; readonly reason: string };
