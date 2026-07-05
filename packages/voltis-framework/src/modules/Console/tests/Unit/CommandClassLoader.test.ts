import { describe, expect, test } from "bun:test";

import { CommandClassLoader } from "@voltis/modules/Console/Invocation/CommandClassLoader";
import type { CommandManifestCommand } from "@voltis/modules/Console/Manifest/CommandManifestEntry";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import {
    createTestClassMetadata,
    createTestServiceContainer,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

const manifestClassKey = "modules/Reporting/Interface/Commands/GenerateReportCommand.ts#GenerateReportCommand";

function createManifestCommand(overrides: Partial<CommandManifestCommand> = {}): CommandManifestCommand
{
    return {
        commandName: "reports:generate",
        description: null,
        classKey: manifestClassKey,
        className: "GenerateReportCommand",
        exportKind: ClassExportKind.NAMED,
        registryNamedExportIdentifier: "GenerateReportCommand",
        promptForMissingInput: false,
        signature: { arguments: [], options: [] },
        ...overrides,
    };
}

/**
 * Builds a container whose compiled class registry serves `constructor`
 * for the manifest's class key. The registry path is the identity-keyed
 * loading route, so the stale-manifest checks run against a class the
 * test controls without any file on disk.
 */
function createContainerServing(classKey: string, className: string, servedConstructor: unknown): ServiceContainer
{
    const classMetadata = createTestClassMetadata({
        className: className,
        classKey: classKey,
        filePath: classKey.split("#")[0] ?? classKey,
    });

    return new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: new Map([[classKey, classMetadata]]),
        classNameIndex: new Map([[className, [classKey]]]),
        compiledClassRegistry: {
            byClassKey: new Map([[classKey, servedConstructor as ServiceConstructor]]),
            byConstructor: new Map([[servedConstructor as ServiceConstructor, classKey]]),
            moduleEntries: [],
        },
    });
}

describe("CommandClassLoader", () => {
    describe("load — happy path", () => {
        test("returns the exact loaded constructor when the class still carries the manifest's signature", async () => {
            class GenerateReportCommandStandIn
            {
                public static readonly signature = defineSignature("reports:generate");
            }

            const container = createContainerServing(
                manifestClassKey,
                "GenerateReportCommand",
                GenerateReportCommandStandIn
            );
            const loader = new CommandClassLoader(container);

            const loadedCommandClass = await loader.load(createManifestCommand());

            expect(loadedCommandClass).toBe(GenerateReportCommandStandIn as unknown as typeof loadedCommandClass);
            expect(loadedCommandClass.signature.commandName).toBe("reports:generate");
        });
    });

    describe("load — class key no longer resolves (class moved or renamed since extraction)", () => {
        test("fails loud with the missing-metadata error naming the class key and the recompile remedy", async () => {
            // Empty dependency map: the manifest still records the class,
            // but the container has never heard of it — the shape left
            // behind when a command file is moved or renamed.
            const container = createTestServiceContainer();
            const loader = new CommandClassLoader(container);

            const staleManifestCommand = createManifestCommand({
                classKey: "modules/Ghost/GhostCommand.ts#GhostCommand",
                className: "GhostCommand",
            });

            await expect(loader.load(staleManifestCommand)).rejects.toThrow(
                /No class metadata found for canonical key 'modules\/Ghost\/GhostCommand\.ts#GhostCommand'/
            );
            await expect(loader.load(staleManifestCommand)).rejects.toThrow(
                /re-run the compiler/
            );
        });
    });

    describe("load — stale manifest sanity checks", () => {
        test("a class that no longer declares a static signature is rejected with the manifest-cache remedy, not dispatched", async () => {
            // The class resolves fine — the staleness is that its
            // declaration changed shape since the manifest was extracted.
            class SignatureShedCommandStandIn
            {
            }

            const container = createContainerServing(
                manifestClassKey,
                "GenerateReportCommand",
                SignatureShedCommandStandIn
            );
            const loader = new CommandClassLoader(container);

            await expect(loader.load(createManifestCommand())).rejects.toThrow(
                /no longer declares a 'static signature'/
            );
            await expect(loader.load(createManifestCommand())).rejects.toThrow(
                /Delete 'storage\/framework\/cache\/command-manifest\.json'/
            );
            await expect(loader.load(createManifestCommand())).rejects.toThrow(
                /'GenerateReportCommand' \(modules\/Reporting\/Interface\/Commands\/GenerateReportCommand\.ts#GenerateReportCommand\)/
            );
        });

        test("a class whose signature now declares a different command name is rejected, naming both names", async () => {
            class RenamedCommandStandIn
            {
                public static readonly signature = defineSignature("reports:regenerate");
            }

            const container = createContainerServing(
                manifestClassKey,
                "GenerateReportCommand",
                RenamedCommandStandIn
            );
            const loader = new CommandClassLoader(container);

            await expect(loader.load(createManifestCommand())).rejects.toThrow(
                /now declares command name 'reports:regenerate' but the manifest recorded 'reports:generate'/
            );
            await expect(loader.load(createManifestCommand())).rejects.toThrow(
                /the command manifest is stale/
            );
        });

        test("command names are compared exactly — a casing drift alone triggers the stale-manifest rejection", async () => {
            class CasingDriftCommandStandIn
            {
                public static readonly signature = defineSignature("Reports:Generate");
            }

            const container = createContainerServing(
                manifestClassKey,
                "GenerateReportCommand",
                CasingDriftCommandStandIn
            );
            const loader = new CommandClassLoader(container);

            await expect(loader.load(createManifestCommand())).rejects.toThrow(
                /now declares command name 'Reports:Generate' but the manifest recorded 'reports:generate'/
            );
        });
    });
});
