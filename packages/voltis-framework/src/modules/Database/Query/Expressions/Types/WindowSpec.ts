import type { Expression, OrderExpression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { FrameSpec } from "#voltis/modules/Database/Query/Expressions/Types/FrameSpec";

/** What `.over({ ... })` takes. */
export type WindowSpec<Refs extends string> = {
    readonly partitionBy?: readonly Expression<unknown, Refs, boolean>[];
    readonly orderBy?: readonly OrderExpression<Refs>[];
    readonly frame?: FrameSpec;
};
