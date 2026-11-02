import type { AnyLoadStep } from "@voltis/modules/Database/Orm/Types/LoadStep";

/**
 * Any relation handle whose relations start from the table aliased
 * `RootAlias`: what a repository over that table loads, read
 * structurally through the handle's type-only `$loads`.
 */
export type RelationHandleFrom<RootAlias extends string> = {
    readonly $loads: {
        readonly root: RootAlias;
        readonly steps: readonly AnyLoadStep[];
    };
};
