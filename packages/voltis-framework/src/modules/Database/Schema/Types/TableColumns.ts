import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnReference } from "#voltis/modules/Database/Query/Expressions/Types/ColumnReference";

/**
 * One typed column reference per declared property — the lens over the
 * runtime column objects `TableReference` builds.
 */
export type TableColumns<Alias extends string, Definitions extends ColumnDefinitions> = {
    readonly [Name in keyof Definitions & string]: ColumnReference<
        Alias,
        Name,
        Definitions[Name]["$state"],
        Definitions[Name]["$family"],
        Definitions[Name]["$sqlType"]
    >;
};
