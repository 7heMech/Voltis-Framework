/**
 * What the row reader made of one cell: its value, or that the cell is
 * outside its domain. A cell that may be NULL carries `null` as a value.
 */
export type SessionCellReading<ValueType> =
    | { readonly outcome: "valid"; readonly value: ValueType }
    | { readonly outcome: "invalid" };
