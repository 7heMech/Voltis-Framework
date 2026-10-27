/**
 * A cell's type as a table repository's row hands it out. A bytes cell
 * is read as a copy, since nothing can guard a byte array that code in
 * another request might hold, so it is typed read-only: an edit made in
 * place, which would change only the copy, is a compile error, and the
 * cell changes by assigning a new array. Each element of an array of
 * bytes is read as a copy too. Every other cell is as its table
 * declares it.
 */
export type HandedOutCell<CellType> =
    CellType extends Uint8Array
        ? Readonly<Uint8Array>
        : CellType extends readonly unknown[]
            ? { [Index in keyof CellType]: HandedOutCell<CellType[Index]> }
            : CellType;
