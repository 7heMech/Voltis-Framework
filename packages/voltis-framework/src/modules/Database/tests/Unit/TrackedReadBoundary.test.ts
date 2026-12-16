import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";

import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * Only the unit-of-work engine begins a tracked read. A `TrackedRead` is
 * built in `UnitOfWorkEngine.beginRead()`, which refuses a scope that
 * has ended, so a read path that built one itself would skip that
 * refusal and send its SQL late. TypeScript has no package-private
 * constructor, so this scan of the shipped source stands in for one:
 * building a `TrackedRead` needs the class at run time, and only the
 * engine imports it so, while every other file names it as a type. A
 * dynamic `import()` is the graph's one blind spot, pinned in its own
 * suite.
 */

const graph = RuntimeImportGraph.ofFramework();
const TRACKED_READ_PATH = join(graph.modulesRoot, "Database", "Orm", "UnitOfWork", "TrackedRead.ts");
const ENGINE_RELATIVE_PATH = join("Database", "Orm", "UnitOfWork", "UnitOfWorkEngine.ts");

/** The shipped files that load `TrackedRead` at run time, as paths under the modules root. */
function runtimeImportersOfTrackedRead(): readonly string[]
{
    return graph.sourceFilesUnder(graph.modulesRoot)
        .filter((filePath) => graph.runtimeSpecifiersOf(filePath).some((specifier) => graph.resolve(specifier, filePath) === TRACKED_READ_PATH))
        .map((filePath) => relative(graph.modulesRoot, filePath));
}

describe("who may build a tracked read", () => {
    test("the engine loads TrackedRead at run time, so the scan below sees the one place a read is begun", () => {
        expect(runtimeImportersOfTrackedRead()).toContain(ENGINE_RELATIVE_PATH);
    });

    test("no other shipped file loads TrackedRead at run time, so none can build one and skip the engine's refusal", () => {
        expect(runtimeImportersOfTrackedRead()).toEqual([ENGINE_RELATIVE_PATH]);
    });
});
