import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "bun:test";

import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { ClassNameReadScanner } from "#voltis/modules/Testing/Internal/TypeScript/ClassNameReadScanner";

/**
 * The ORM keys everything by identity: maps by the table declaration
 * and the constructor reference, entity equality by the constructor,
 * and diagnostics name a class by `readConstructorName()`, which honours
 * a `displayName`. A minifier renames classes and functions, so a read
 * of their `name` would give another name in a minified build — one an
 * unrelated class may share — and break a lookup, a key or a message
 * built from it.
 *
 * This scan proves the ORM's own source reads no class's or function's
 * name: the repositories and the unit of work, the domain and
 * application layers, resources, the controller, middleware and
 * command bases whose commit methods reach the unit of work, the
 * Events module, which keys listeners by event class and names a
 * listener or an event in its messages, the Job and Queue modules,
 * which name a job in their messages and logs, and the View module,
 * which names a view in its messages and logs. The
 * compiler's types tell such a read apart from the `name` a column or a
 * relation carries as data, and from the `name` an error sets on
 * itself. The scanner refuses a file whose import does not resolve, so
 * the scan cannot pass because the compiler could not see the classes
 * a file imports. A scan builds one compiler program over much of the
 * framework, so its case sits behind the slow-test gate, beside a fast
 * case pinning what it scans.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FRAMEWORK_TSCONFIG = fileURLToPath(new URL("../../../../../tsconfig.json", import.meta.url));

const SCANNED_DIRECTORIES: readonly string[] = ["Database/Orm", "Domain", "Application", "Http/Resources", "Events", "Job", "Queue", "Session", "View", "Http/View", "Mail", "Auth"];
const SCANNED_FILES: readonly string[] = ["Http/Controllers/Controller.ts", "Http/Middleware/Middleware.ts", "Console/Command.ts"];

function collectSourceFiles(directory: string): readonly string[]
{
    return readdirSync(directory).flatMap((entry) =>
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            // A suite reads names on purpose, to assert what an error is called.
            return entry === "tests" ? [] : collectSourceFiles(fullPath);
        }

        return entry.endsWith(".ts") ? [fullPath] : [];
    });
}

function scannedSourceFiles(): readonly string[]
{
    return [
        ...SCANNED_DIRECTORIES.flatMap((directory) => collectSourceFiles(join(MODULES_ROOT, ...directory.split("/")))),
        ...SCANNED_FILES.map((file) => join(MODULES_ROOT, ...file.split("/"))),
    ];
}

function readablePath(filePath: string): string
{
    return relative(MODULES_ROOT, filePath).split(sep).join("/");
}

describe("the ORM reads no class's or function's name", () => {
    test("the scan reaches the unit of work, the repositories, the domain and application layers, resources, the three bases and the Events module", () => {
        const scanned = scannedSourceFiles().map(readablePath);

        expect(scanned).toEqual(expect.arrayContaining([
            "Database/Orm/UnitOfWork/CommitPlanner.ts",
            "Database/Orm/Repositories/RepositoryCore.ts",
            "Database/Orm/Relations/RelationLoader.ts",
            "Domain/Entity.ts",
            "Domain/Internal/StructuralEquality.ts",
            "Application/Service.ts",
            "Application/Handler.ts",
            "Http/Resources/Resource.ts",
            "Http/Controllers/Controller.ts",
            "Http/Middleware/Middleware.ts",
            "Console/Command.ts",
            "Events/EventDispatcher.ts",
            "Events/ListenerRegistry.ts",
            "Database/Orm/UnitOfWork/DomainEventReleaser.ts",
            "Application/Job.ts",
            "Job/JobKernel.ts",
            "Job/Invocation/JobActionInvoker.ts",
            "Queue/QueueManager.ts",
            "Queue/Internal/JobPlacement.ts",
            "Session/RequestSession.ts",
            "Session/Drivers/Database/DatabaseSessionDriver.ts",
            "View/View.ts",
            "View/Rendering/ViewRenderPass.ts",
            "Http/View/RequestViewRendering.ts",
            "Mail/MailClassGuard.ts",
            "Mail/Composition/MailComposer.ts",
        ]));
        expect(scanned.some((filePath) => filePath.includes("/tests/"))).toBe(false);
    });

    // The scan takes about three seconds on an idle machine, close to the
    // runner's default limit of five, so it has a limit of its own.
    slowTest("no file in it reads a class's or a function's name, through constructor or otherwise", () => {
        const reads = new ClassNameReadScanner(FRAMEWORK_TSCONFIG).scan(scannedSourceFiles());

        expect(reads.map((read) => `${readablePath(read.filePath)}:${read.line} ${read.expression}`)).toEqual([]);
    }, 30_000);
});
