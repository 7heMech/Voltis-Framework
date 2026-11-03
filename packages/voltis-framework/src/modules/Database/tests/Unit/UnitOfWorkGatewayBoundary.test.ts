import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The application's bases — `Controller` and `Middleware` in Http,
 * `Command` in Console, `Service` and `Handler` in Application — reach
 * the unit of work through ONE seam, `UnitOfWorkGateway`, and the seam
 * loads nothing that leads back into them.
 *
 * The Database module already reaches Http and Console at runtime:
 * `SelectQueryBuilder` reaches Http through Pagination's cursor
 * exception, and `StatementBuilder` imports Console's control-character
 * sanitiser. A gateway that loaded the engine, the manager or a builder
 * would close a cycle — Http's `Controller` evaluating while a Database
 * file it started is still waiting for it — and a cycle surfaces as a
 * class read before its declaration has run, depending on which file
 * loads first. These scans read the real source, so an import that
 * closes the loop fails here.
 */

const graph = RuntimeImportGraph.ofFramework();
const GATEWAY_PATH = join(graph.modulesRoot, "Database", "Orm", "UnitOfWork", "UnitOfWorkGateway.ts");

/** The bases, each importing the gateway, as paths under the modules root. */
const BASE_PATHS = [
    "Application/Handler.ts",
    "Application/Listener.ts",
    "Application/Service.ts",
    "Application/Subscriber.ts",
    "Console/Command.ts",
    "Http/Controllers/Controller.ts",
    "Http/Middleware/Middleware.ts",
];

/**
 * Every file outside the Container module the gateway may load, itself
 * included: each was checked to lead nowhere else. The engine's slot
 * binds the Domain module's entity-ownership seam with the engine, so
 * the bridge and the Domain internals it reaches load with it; Domain
 * imports nothing from the modules the bases live in. A commit outside
 * any request scope dispatches the events declared on it through the
 * Events module's dispatch seam, which reaches only the dispatcher's
 * slot.
 */
const GATEWAY_DATABASE_CLOSURE = [
    "Database/Errors/DatabaseError.ts",
    "Database/Errors/UnitOfWorkUnavailableError.ts",
    "Database/Internal/GlobalUnitOfWorkEngineAccessor.ts",
    "Database/Orm/Internal/DomainBridge.ts",
    "Database/Orm/UnitOfWork/UnitOfWorkGateway.ts",
    "Domain/Internal/DomainEventProtocol.ts",
    "Domain/Internal/EntityIdentityProtocol.ts",
    "Domain/Internal/EntityOwnership.ts",
    "Domain/Internal/StructuralEquality.ts",
    "Events/EventDispatchGateway.ts",
    "Events/Internal/GlobalEventDispatcherAccessor.ts",
];

const ENGINE_SPECIFIERS = [
    "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor",
    "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine",
];

describe("the unit-of-work gateway's boundary", () => {
    test("the gateway loads only the Container module's slots and request scope, two errors, the engine's slot and the Events module's dispatch seam", () => {
        const closureOutsideContainer = graph.runtimeClosureOf(GATEWAY_PATH).filter((modulesRelativePath) => modulesRelativePath.startsWith("Container/") === false);

        // A new entry is a deliberate act: add it once its own closure
        // is checked to stay out of Http, Console and Application.
        expect(closureOutsideContainer).toEqual(GATEWAY_DATABASE_CLOSURE);
    });

    test("every base imports the gateway at run time, so the scans below see the seam", () => {
        const basesWithoutGateway = BASE_PATHS.filter((basePath) =>
            graph.runtimeSpecifiersOf(join(graph.modulesRoot, basePath)).includes("@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway") === false);

        expect(basesWithoutGateway).toEqual([]);
    });

    test("no Http, Console or Application file imports the engine or its slot — not even for types", () => {
        const offenders = ["Http", "Console", "Application"].flatMap((moduleName) =>
            graph.sourceFilesUnder(join(graph.modulesRoot, moduleName)).flatMap((filePath) => graph.importsOf(filePath)
                .filter((statement) => ENGINE_SPECIFIERS.includes(statement.specifier))
                .map((statement) => `${graph.relativeToModules(filePath)} imports ${statement.specifier}`)));

        // The fix is a method on the gateway, never a direct import.
        expect(offenders).toEqual([]);
    });

    test("the walk sees the Database module's existing route into Http, so a clean closure above is a real one", () => {
        // If this ever finds no path, the Database module no longer
        // reaches Http, and the reason the gateway stays light has
        // changed: revisit its docblock before relaxing anything here.
        const builderPath = graph.shortestRuntimePath(
            join(graph.modulesRoot, "Database", "Query", "Builders", "SelectQueryBuilder.ts"),
            (modulesRelativePath) => modulesRelativePath.startsWith("Http/")
        );

        expect(builderPath).not.toBeNull();
    });
});
