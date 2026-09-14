import type { ColumnDefault } from "@voltis/modules/Database/Schema/Types/ColumnDefault";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { ReferencesThunk } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The fields a modifier may rewrite when it clones a declaration —
 * every key optional, so each modifier states only what it changes.
 */
export type ColumnDefinitionPatch = {
    readonly columnName?: string | null;
    readonly isNullable?: boolean;
    readonly defaultValue?: ColumnDefault | null;
    readonly isPrimary?: boolean;
    readonly referencedColumn?: ReferencesThunk | null;
    readonly declaredDecode?: DeclaredDecode;
};
