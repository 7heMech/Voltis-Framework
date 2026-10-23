import { join as joinPath } from "node:path";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Composes the shared unit-of-work scenario: `minimal-app` with the
 * `Journal` module, whose requests and commands stage an entry and never
 * commit it, and the app's log written as JSON lines to a file in its
 * `storage/`. The app has no database, and needs none: staging sends no
 * SQL, and the unit of work's report at a scope's end is a log record.
 *
 * Each request or command names itself by a key, and the module's
 * witness logs one record carrying it when the scope ends, after
 * whatever the unit of work reported then: a case reads the log through
 * that record with `LogFileReader.entriesThrough(...)`, so it never
 * reads before the scope's end has been logged.
 *
 * The HTTP and console suites drive this same app, so the composition
 * lives here once.
 */
export class UnitOfWorkAppFixture
{
    public static readonly displayName: string = "UnitOfWorkAppFixture";

    private static readonly MODULE_FILES: readonly string[] = [
        "modules/Journal/Infrastructure/Persistence/JournalEntryRepository.ts",
        "modules/Journal/Infrastructure/Persistence/Schema/JournalEntriesTable.ts",
        "modules/Journal/Infrastructure/Services/ScopeEndWitness.ts",
        "modules/Journal/Interface/Commands/StageEntryCommand.ts",
        "modules/Journal/Interface/Commands/StageEntryUnscopedCommand.ts",
        "modules/Journal/Interface/Controllers/JournalController.ts",
        "modules/Journal/Interface/Routes/journal.routes.ts",
        "modules/Journal/JournalModule.ts",
        "shared/Infrastructure/Persistence/TableRepository.ts",
    ];

    /** Composes the scenario's app and returns its root. */
    public static compose(): Promise<string>
    {
        return FeatureFixtureComposer.compose("minimal-app", UnitOfWorkAppFixture.overrides());
    }

    /**
     * The files the scenario lays over `minimal-app`: the `Journal`
     * module, the shared base its repository extends, and logging to a
     * JSON file.
     */
    public static overrides(): FixtureOverrides
    {
        return {
            ...Object.fromEntries(UnitOfWorkAppFixture.MODULE_FILES.map((relativePath) => [
                relativePath,
                { copyFrom: FeatureFixtureComposer.overridePath("unit-of-work", relativePath) },
            ])),
            "config/logging.ts": {
                copyFrom: FeatureFixtureComposer.overridePath("http-lifecycle", "logging-file-json.ts"),
            },
        };
    }

    /** The JSON log file a composed app writes. */
    public static logFilePath(applicationRoot: string): string
    {
        return joinPath(applicationRoot, "storage/logs/app.log");
    }
}
