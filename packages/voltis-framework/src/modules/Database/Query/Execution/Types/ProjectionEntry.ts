import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";

/**
 * One projected cell: the internal alias the driver returns it under
 * (`c0`, `c1`, …), the path it lands on in the output row (`["users",
 * "createdAt"]` nested, `["createdAt"]` flat), and what the decoder
 * needs to read it. A `hidden` entry rides the projection for keyset
 * ordering and is stripped by the assembler — never part of the row.
 */
export type ProjectionEntry = {
    readonly alias: string;
    readonly path: readonly string[];
    readonly family: ColumnFamily;
    readonly decode: DeclaredDecode;
    readonly hidden: boolean;
};
