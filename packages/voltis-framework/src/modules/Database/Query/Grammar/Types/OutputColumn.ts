import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";

/**
 * One column a source exposes to the statement around it: the key the
 * row carries it under, the name the SQL references it by (a table's
 * declared column; a subquery's or a values list's output key), and
 * what the decoder needs when it is projected.
 */
export type OutputColumn = {
    readonly key: string;
    readonly sqlName: string;
    readonly family: ColumnFamily;
    readonly decode: DeclaredDecode;

    /** Set for an encrypted column's cell: what it decrypts under after assembly. */
    readonly encryption?: ColumnEncryption;

    /** Set for a vector column: the declared component count its projected cells are checked against on read. */
    readonly dimensions?: number;
};
