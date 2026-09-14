import type { EmittedProjection } from "@voltis/modules/Database/Query/Grammar/Types/EmittedProjection";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ProjectionAliasing } from "@voltis/modules/Database/Query/Grammar/Types/ProjectionAliasing";
import type { StatementEmission } from "@voltis/modules/Database/Query/Grammar/Internal/StatementEmission";
import type { StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/** One emitter per statement kind — exhaustive by construction: a kind without an emitter, or an emitter without a kind, is a type error. */
export type StatementEmitterTable = {
    readonly [Kind in StatementNode["kind"]]: (
        node: Extract<StatementNode, { readonly kind: Kind }>,
        emission: StatementEmission,
        aliasing: ProjectionAliasing
    ) => EmittedProjection;
};

/** One emitter per expression kind, exhaustive the same way. */
export type ExpressionEmitterTable = {
    readonly [Kind in ExpressionNode["kind"]]: (
        node: Extract<ExpressionNode, { readonly kind: Kind }>,
        emission: StatementEmission
    ) => void;
};
