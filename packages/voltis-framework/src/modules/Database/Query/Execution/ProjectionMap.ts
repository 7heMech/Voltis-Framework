import { ProjectionShape } from "@voltis/modules/Database/Query/Execution/Types/ProjectionShape";
import type { ProjectionEntry } from "@voltis/modules/Database/Query/Execution/Types/ProjectionEntry";
import type { ProjectionSource } from "@voltis/modules/Database/Query/Execution/Types/ProjectionSource";

/**
 * What the grammar emits beside a statement's text: every projected
 * cell with its internal alias and output path, and — for a nested
 * shape — the sources rows nest under. The driver returns flat rows
 * keyed by the internal aliases; the row assembler builds the output
 * rows from this map, so rows are keyed by property names and nested
 * rows are assembled without name guessing.
 */
export class ProjectionMap
{
    public constructor(
        public readonly shape: ProjectionShape,
        public readonly entries: readonly ProjectionEntry[],
        public readonly sources: readonly ProjectionSource[]
    )
    {
    }

    /** A statement with no rows to assemble (a truncate). */
    public static empty(): ProjectionMap
    {
        return new ProjectionMap(ProjectionShape.Flat, [], []);
    }

    public get isNested(): boolean
    {
        return this.shape === ProjectionShape.Nested;
    }

    /** The entries that reach the output row — hidden keyset entries excluded. */
    public visibleEntries(): readonly ProjectionEntry[]
    {
        return this.entries.filter((entry) => entry.hidden === false);
    }
}
