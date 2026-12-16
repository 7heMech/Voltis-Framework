import type { SchemaFindingKind } from "#voltis/modules/Database/Schema/Registry/Types/SchemaFindingKind";
import type { SchemaSource } from "#voltis/modules/Database/Schema/Registry/Types/SchemaSource";

/**
 * One problem `schema:validate` reports: its kind, the file it is
 * attributed to, the table it concerns when there is one, and a
 * message. Every string is raw — table, column and enum names, file
 * paths and error text all came off disk — and is sanitised by the
 * command at the render site, never here.
 */
export type SchemaFinding = {
    readonly kind: SchemaFindingKind;
    readonly source: SchemaSource;
    readonly tableName: string | null;
    readonly message: string;
};
