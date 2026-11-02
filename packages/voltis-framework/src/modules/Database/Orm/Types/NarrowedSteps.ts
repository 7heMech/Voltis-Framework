import type { AnyLoadStep } from "@voltis/modules/Database/Orm/Types/LoadStep";

/**
 * A handle's path once its last relation is narrowed with `where()`:
 * that relation, when it holds one row, may now hold none, since the
 * related row need not match.
 */
export type NarrowedSteps<Steps extends readonly AnyLoadStep[]> =
    Steps extends readonly [...infer EarlierSteps extends readonly AnyLoadStep[], infer LastStep extends AnyLoadStep]
        ? readonly [
            ...EarlierSteps,
            {
                readonly name: LastStep["name"];
                readonly row: LastStep["row"];
                readonly cardinality: LastStep["cardinality"] extends "one" | "one-unless-retired" ? "one-or-null" : LastStep["cardinality"];
            },
        ]
        : Steps;
