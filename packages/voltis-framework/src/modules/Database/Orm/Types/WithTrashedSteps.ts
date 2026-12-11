import type { AnyLoadStep } from "#voltis/modules/Database/Orm/Types/LoadStep";

/**
 * A handle's path once its last relation loads retired rows too, with
 * `withTrashed()`: a relation that holds one row unless it is retired
 * now always holds it.
 */
export type WithTrashedSteps<Steps extends readonly AnyLoadStep[]> =
    Steps extends readonly [...infer EarlierSteps extends readonly AnyLoadStep[], infer LastStep extends AnyLoadStep]
        ? readonly [
            ...EarlierSteps,
            {
                readonly name: LastStep["name"];
                readonly row: LastStep["row"];
                readonly cardinality: LastStep["cardinality"] extends "one-unless-retired" ? "one" : LastStep["cardinality"];
            },
        ]
        : Steps;
