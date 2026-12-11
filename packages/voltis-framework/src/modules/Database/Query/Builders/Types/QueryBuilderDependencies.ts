import type { QueryBuilderServices } from "#voltis/modules/Database/Query/Execution/Types/QueryBuilderServices";
import type { QueryTarget } from "#voltis/modules/Database/Query/Execution/QueryTarget";

/** What every builder holds: the target it executes against and the connection entry's shared services — nothing else. */
export type QueryBuilderDependencies = {
    readonly target: QueryTarget;
    readonly services: QueryBuilderServices;
};
