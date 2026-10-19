import type { ColumnCipher } from "@voltis/modules/Database/Query/Execution/ColumnCipher";
import type { CursorCodec } from "@voltis/modules/Database/Query/Execution/CursorCodec";
import type { DebugSqlRenderer } from "@voltis/modules/Database/Query/Execution/DebugSqlRenderer";
import type { PaginationRequestReader } from "@voltis/modules/Pagination/Request/PaginationRequestReader";
import type { QueryBuilderSettings } from "@voltis/modules/Database/Query/Execution/Types/QueryBuilderSettings";
import type { QueryGrammar } from "@voltis/modules/Database/Query/Grammar/QueryGrammar";
import type { RowAssembler } from "@voltis/modules/Database/Query/Execution/RowAssembler";
import type { StatementAnnotator } from "@voltis/modules/Database/Query/Execution/StatementAnnotator";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * The builder-side services one connection entry shares: built once
 * in `DatabaseManager.buildConnection` beside the dialect, required by
 * the connection, optional on the transaction runner (a hand-built
 * runner without them refuses the builder verbs).
 */
export type QueryBuilderServices = {
    readonly grammar: QueryGrammar;
    readonly assembler: RowAssembler;
    readonly debugRenderer: DebugSqlRenderer;
    readonly cursorCodec: CursorCodec;
    readonly paginationRequestReader: PaginationRequestReader;
    readonly annotator: StatementAnnotator;
    readonly columnCipher: ColumnCipher;
    readonly settings: QueryBuilderSettings;

    /**
     * Reads the time a write stamps its table's timestamps with — the
     * framework clock, so a clock frozen in a test freezes the stamps
     * too — once each time a builder compiles a statement.
     */
    readonly statementClock: () => Instant;
};
