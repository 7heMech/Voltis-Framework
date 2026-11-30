import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The Events module sits below every module that announces or reacts
 * to events: Database connects to it at boot, and the application
 * layer's bases dispatch through it. So it imports nothing from them —
 * no Database, Application, Domain, Http, Console, Job, Queue, Session or View file, not
 * even for a type — and from System only the `FrameworkModule` base its own
 * framework module extends. And code elsewhere reaches the dispatcher
 * through the gateway, the facade or the container, never the slot's
 * accessor. These scans read the real source.
 */

const graph = RuntimeImportGraph.ofFramework();
const EVENTS_ROOT = join(graph.modulesRoot, "Events");
const ACCESSOR_SPECIFIER = "@voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";

/** The modules above Events, which it must never import. */
const MODULES_ABOVE = ["Database", "Application", "Domain", "Http", "Console", "Job", "Queue", "Session", "View", "Mail", "Auth"];

describe("the Events module's boundary", () => {
    test("no Events file imports Database, Application, Domain, Http, Console, Job, Queue, Session, View or Mail — type-only imports included", () => {
        const offenders = graph.sourceFilesUnder(EVENTS_ROOT).flatMap((filePath) => graph.importsOf(filePath)
            .filter((statement) => MODULES_ABOVE.some((moduleName) => statement.specifier.startsWith(`@voltis/modules/${moduleName}/`)))
            .map((statement) => `${graph.relativeToModules(filePath)} imports ${statement.specifier}`));

        // The fix is a seam in the higher module, never an import here.
        expect(offenders).toEqual([]);
    });

    test("from System, an Events file imports only the FrameworkModule base", () => {
        const systemImports = graph.sourceFilesUnder(EVENTS_ROOT)
            .flatMap((filePath) => graph.importsOf(filePath))
            .map((statement) => statement.specifier)
            .filter((specifier) => specifier.startsWith("@voltis/modules/System/"));

        expect([...new Set(systemImports)]).toEqual(["@voltis/modules/System/FrameworkModule"]);
    });

    test("no Events file has a runtime path into the Database module, which connects to Events at boot", () => {
        const pathsIntoDatabase = graph.sourceFilesUnder(EVENTS_ROOT).flatMap((filePath) =>
        {
            const pathIn = graph.shortestRuntimePath(filePath, (modulesRelativePath) => modulesRelativePath.startsWith("Database/"));

            return pathIn === null ? [] : [pathIn.join(" -> ")];
        });

        expect(pathsIntoDatabase).toEqual([]);
    });

    test("no Http, Console, Application or Database file imports the dispatcher's slot accessor — not even for a type", () => {
        const offenders = ["Http", "Console", "Application", "Database"].flatMap((moduleName) =>
            graph.sourceFilesUnder(join(graph.modulesRoot, moduleName)).flatMap((filePath) => graph.importsOf(filePath)
                .filter((statement) => statement.specifier === ACCESSOR_SPECIFIER)
                .map((statement) => `${graph.relativeToModules(filePath)} imports ${statement.specifier}`)));

        // The bases go through EventDispatchGateway; Database through the facade.
        expect(offenders).toEqual([]);
    });

    test("the scans see the Events module's files and its imports, so a clean result above is a real one", () => {
        const eventsFiles = graph.sourceFilesUnder(EVENTS_ROOT).map((filePath) => graph.relativeToModules(filePath));
        const gatewayImporters = graph.sourceFilesUnder(join(graph.modulesRoot, "Application"))
            .filter((filePath) => graph.importsOf(filePath).some((statement) => statement.specifier === "@voltis/modules/Events/EventDispatchGateway"));

        expect(eventsFiles).toContain("Events/EventDispatcher.ts");
        expect(eventsFiles).toContain("Events/EventsFrameworkModule.ts");
        expect(gatewayImporters.length).toBeGreaterThan(0);
    });
});
