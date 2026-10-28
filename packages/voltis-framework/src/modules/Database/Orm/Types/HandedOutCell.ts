/**
 * A cell's type as a table repository's row hands it out. Inside a
 * request a bytes cell is read as a copy, since nothing can guard a
 * byte array that code in another request might hold, so it is typed
 * read-only: assigning one of its bytes is a compile error, a method
 * that edits in place, such as `fill()`, changes only the copy, and the
 * cell changes by assigning a new array. Each element of an array of
 * bytes is read as a copy there too. Outside any request the row is
 * plain, so such a method changes the row's own cell. Every other cell
 * is as its table declares it.
 */
export type HandedOutCell<CellType> =
    CellType extends Uint8Array
        ? Readonly<Uint8Array>
        : CellType extends readonly unknown[]
            ? { [Index in keyof CellType]: HandedOutCell<CellType[Index]> }
            : CellType;
