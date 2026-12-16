import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { ProjectionMap } from "#voltis/modules/Database/Query/Execution/ProjectionMap";

/** What the grammar compiles a statement to: the `CompiledStatement` the foundation executes, and the projection map the assembler reads the rows with. */
export type CompiledQuery = {
    readonly statement: CompiledStatement;
    readonly projection: ProjectionMap;
};
