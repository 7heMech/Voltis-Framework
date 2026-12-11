import type { SourceFamilies } from "#voltis/modules/Database/Query/Builders/Types/QueryState";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";

/**
 * The query-builder state behind a repository query: one table source
 * and nothing left unresolved. A repository query types its own
 * conditions and results, so its builder carries plain rows.
 */
export type RepositoryQueryState = {
    readonly sources: readonly [{
        readonly alias: string;
        readonly row: DatabaseRow;
        readonly families: SourceFamilies;
        readonly nullable: false;
    }];
    readonly selection: null;
    readonly free: never;
};
