import type { ColumnDefault } from "@voltis/modules/Database/Schema/Types/ColumnDefault";
import type { ColumnReferenceFacts } from "@voltis/modules/Database/Schema/Types/ColumnReferenceFacts";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { GeneratedColumnFacts } from "@voltis/modules/Database/Schema/Types/GeneratedColumnFacts";
import type { IdentityGeneration } from "@voltis/modules/Database/Types/IdentityGeneration";

/**
 * The fields a modifier may rewrite when it clones a declaration —
 * every key optional, so each modifier states only what it changes.
 */
export type ColumnDefinitionPatch = {
    readonly columnName?: string | null;
    readonly isNullable?: boolean;
    readonly defaultValue?: ColumnDefault | null;
    readonly isPrimary?: boolean;
    readonly reference?: ColumnReferenceFacts | null;
    readonly isUnique?: boolean;
    readonly isIndexed?: boolean;
    readonly commentText?: string | null;
    readonly identityGeneration?: IdentityGeneration | null;
    readonly generation?: GeneratedColumnFacts | null;
    readonly declaredDecode?: DeclaredDecode;
};
