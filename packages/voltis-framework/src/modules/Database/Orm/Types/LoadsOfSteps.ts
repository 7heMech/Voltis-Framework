import type { AnyLoadStep } from "@voltis/modules/Database/Orm/Types/LoadStep";
import type { RelationLoad } from "@voltis/modules/Database/Orm/Types/RelationLoad";

/**
 * The loads one handle asks for, read off its path: each step's relation
 * holding the steps after it, so `comments.author` asks for comments,
 * each with its author.
 */
export type LoadsOfSteps<Steps extends readonly AnyLoadStep[]> =
    Steps extends readonly [infer FirstStep extends AnyLoadStep, ...infer LaterSteps extends readonly AnyLoadStep[]]
        ? { readonly [Name in FirstStep["name"]]: RelationLoad<FirstStep["row"], FirstStep["cardinality"], LoadsOfSteps<LaterSteps>> }
        : {};
