import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { Input } from "@voltis/modules/Console/Input/Input";
import { CommandClassLoader } from "@voltis/modules/Console/Invocation/CommandClassLoader";
import { ConsoleCommandInvoker } from "@voltis/modules/Console/Invocation/ConsoleCommandInvoker";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import type { CommandManifestCommand } from "@voltis/modules/Console/Manifest/CommandManifestEntry";
import type { CommandClass } from "@voltis/modules/Console/Types/CommandClass";
import { DependencyMapCompiler } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";

/**
 * End-to-end dependency injection for console commands: a mock userland
 * app is written to a temp dir, scanned by the REAL DependencyMapCompiler,
 * served by a REAL ServiceContainer, loaded through CommandClassLoader's
 * dev dynamic-import path, and dispatched through ConsoleCommandInvoker.
 *
 * The fixture command exercises all three injection surfaces at once:
 *
 * - constructor DI (a repository plus a request-scoped recorder),
 * - handle() method injection with framework parameters (Input /
 *   ConsoleIo / CommandContext by declared type name) deliberately
 *   scrambled around a container-resolved service parameter,
 * - per-invocation request-scoped lifetimes (constructor and method
 *   share one recorder; the next invocation gets a fresh one).
 *
 * Framework classes are imported by absolute path inside the fixture
 * because the temp dir has no node_modules; the scanner treats those
 * specifiers as out-of-scope (dependencyKey null), exactly like the
 * `voltis/console` bare imports in a real app.
 */

const COMMAND_RELATIVE_PATH = "modules/Reporting/Interface/Commands/GenerateReportCommand.ts";
const REPOSITORY_RELATIVE_PATH = "modules/Reporting/Infrastructure/Services/ReportRepository.ts";
const RECORDER_RELATIVE_PATH = "modules/Reporting/Infrastructure/Services/InvocationRecorder.ts";
const COMMAND_CLASS_KEY = `${COMMAND_RELATIVE_PATH}#GenerateReportCommand`;

const consoleModuleRootPath = fileURLToPath(new URL("../..", import.meta.url));

const tempRootsToRemove: string[] = [];

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

const reportRepositorySource = `export class ReportRepository
{
    public listReportNames(): readonly string[]
    {
        return ["quarterly-sales", "annual-summary"];
    }
}
`;

const invocationRecorderSource = `export class InvocationRecorder
{
}
`;

function buildGenerateReportCommandSource(): string
{
    const commandImportPath = joinPath(consoleModuleRootPath, "Command");
    const contextImportPath = joinPath(consoleModuleRootPath, "CommandContext");
    const inputImportPath = joinPath(consoleModuleRootPath, "Input/Input");
    const ioImportPath = joinPath(consoleModuleRootPath, "Io/ConsoleIo");
    const signatureImportPath = joinPath(consoleModuleRootPath, "Signature/CommandSignature");

    return `import { Command } from "${commandImportPath}";
import type { CommandContext } from "${contextImportPath}";
import type { Input } from "${inputImportPath}";
import type { ConsoleIo } from "${ioImportPath}";
import { defineSignature } from "${signatureImportPath}";
import { InvocationRecorder } from "../../Infrastructure/Services/InvocationRecorder";
import { ReportRepository } from "../../Infrastructure/Services/ReportRepository";

export type CapturedInvocation = {
    readonly input: Input;
    readonly context: CommandContext;
    readonly io: ConsoleIo;
    readonly boundIo: ConsoleIo;
    readonly methodRecorder: InvocationRecorder;
    readonly constructorRecorder: InvocationRecorder;
    readonly repository: ReportRepository;
};

export class GenerateReportCommand extends Command
{
    public static override readonly displayName: string = "GenerateReportCommand";

    public static readonly signature = defineSignature("reports:generate");

    public static readonly capturedInvocations: CapturedInvocation[] = [];

    public constructor(
        private readonly repository: ReportRepository,
        private readonly constructorRecorder: InvocationRecorder
    )
    {
        super();
    }

    public async handle(
        input: Input,
        methodRecorder: InvocationRecorder,
        io: ConsoleIo,
        context: CommandContext
    ): Promise<number>
    {
        GenerateReportCommand.capturedInvocations.push({
            input: input,
            context: context,
            io: io,
            boundIo: this.io,
            methodRecorder: methodRecorder,
            constructorRecorder: this.constructorRecorder,
            repository: this.repository,
        });

        io.line("generated " + this.repository.listReportNames().length + " reports");

        return 0;
    }
}
`;
}

function createManifestCommand(): CommandManifestCommand
{
    return {
        commandName: "reports:generate",
        description: null,
        classKey: COMMAND_CLASS_KEY,
        className: "GenerateReportCommand",
        exportKind: ClassExportKind.NAMED,
        registryNamedExportIdentifier: "GenerateReportCommand",
        promptForMissingInput: false,
        signature: { arguments: [], options: [] },
    };
}

type CapturedStreams = {
    readonly streams: ConsoleIoStreams;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createCapturedStreams(): CapturedStreams
{
    let stdoutText = "";
    let stderrText = "";

    const stdoutStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stdoutText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const stderrStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stderrText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return {
        streams: { stdout: stdoutStream, stderr: stderrStream },
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

type FixtureServiceClass = new () => object;

type FixtureCapturedInvocation = {
    readonly input: unknown;
    readonly context: unknown;
    readonly io: unknown;
    readonly boundIo: unknown;
    readonly methodRecorder: unknown;
    readonly constructorRecorder: unknown;
    readonly repository: unknown;
};

type FixtureCommandClass = CommandClass & {
    readonly capturedInvocations: readonly FixtureCapturedInvocation[];
};

type ConsoleDiFixture = {
    readonly basePath: string;
    readonly container: ServiceContainer;
    /** The class as CommandClassLoader served it from the manifest entry. */
    readonly commandClass: FixtureCommandClass;
    /** The same export imported directly by the test, for identity checks. */
    readonly directlyImportedCommandClass: FixtureCommandClass;
    readonly recorderConstructor: FixtureServiceClass;
    readonly repositoryConstructor: FixtureServiceClass;
};

async function createScannedCommandFixture(): Promise<ConsoleDiFixture>
{
    const basePath = await mkdtemp(joinPath(tmpdir(), "voltis-console-di-"));
    tempRootsToRemove.push(basePath);

    await writeFixtureFile(joinPath(basePath, REPOSITORY_RELATIVE_PATH), reportRepositorySource);
    await writeFixtureFile(joinPath(basePath, RECORDER_RELATIVE_PATH), invocationRecorderSource);
    await writeFixtureFile(joinPath(basePath, COMMAND_RELATIVE_PATH), buildGenerateReportCommandSource());

    const artefacts = await new DependencyMapCompiler().compile({
        basePath: basePath,
        useCache: false,
    });

    const container = new ServiceContainer({
        basePath: basePath,
        dependencyMap: artefacts.dependencyMap,
        classNameIndex: artefacts.classNameIndex,
    });

    const recorderModule = await import(joinPath(basePath, RECORDER_RELATIVE_PATH)) as {
        readonly InvocationRecorder: FixtureServiceClass;
    };
    const repositoryModule = await import(joinPath(basePath, REPOSITORY_RELATIVE_PATH)) as {
        readonly ReportRepository: FixtureServiceClass;
    };
    const commandModule = await import(joinPath(basePath, COMMAND_RELATIVE_PATH)) as {
        readonly GenerateReportCommand: FixtureCommandClass;
    };

    container.requestScoped(recorderModule.InvocationRecorder, recorderModule.InvocationRecorder);

    const commandClass = await new CommandClassLoader(container).load(createManifestCommand());

    return {
        basePath: basePath,
        container: container,
        commandClass: commandClass as FixtureCommandClass,
        directlyImportedCommandClass: commandModule.GenerateReportCommand,
        recorderConstructor: recorderModule.InvocationRecorder,
        repositoryConstructor: repositoryModule.ReportRepository,
    };
}

type CommandInvocationRun = {
    readonly exitCode: number;
    readonly input: Input;
    readonly context: CommandContext;
    readonly io: ConsoleIo;
    readonly stdout: () => string;
};

async function invokeGenerateReport(fixture: ConsoleDiFixture): Promise<CommandInvocationRun>
{
    const captured = createCapturedStreams();
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );
    const input = new Input({ signature: fixture.commandClass.signature, values: {} });
    const context = new CommandContext({
        commandName: "reports:generate",
        basePath: fixture.basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });
    const requestScopedInstanceStore = fixture.container.createRequestScopedInstanceStore();

    const exitCode = await new ConsoleCommandInvoker().invoke({
        commandClass: fixture.commandClass,
        createInstance: (instanceStore) => fixture.container.resolve(
            fixture.commandClass,
            instanceStore ?? undefined
        ),
        input: input,
        context: context,
        serviceContainer: fixture.container,
        requestScopedInstanceStore: requestScopedInstanceStore,
    });

    return {
        exitCode: exitCode,
        input: input,
        context: context,
        io: io,
        stdout: captured.stdout,
    };
}

function captureAt(fixture: ConsoleDiFixture, captureIndex: number): FixtureCapturedInvocation
{
    const capture = fixture.commandClass.capturedInvocations[captureIndex];

    if (capture === undefined)
    {
        throw new Error(`handle() never recorded invocation #${captureIndex} — dispatch did not reach the command`);
    }

    return capture;
}

describe("Console command dependency injection (real container over a scanned mock app)", () => {
    afterEach(async () => {
        for (const tempRoot of tempRootsToRemove)
        {
            await rm(tempRoot, { recursive: true, force: true });
        }

        tempRootsToRemove.length = 0;
    });

    describe("CommandClassLoader — happy load over the dev dynamic-import path", () => {
        test("a manifest entry loads to the very class object the app module exports, signature intact", async () => {
            const fixture = await createScannedCommandFixture();

            expect(fixture.commandClass).toBe(fixture.directlyImportedCommandClass);
            expect(fixture.commandClass.signature.commandName).toBe("reports:generate");
        });
    });

    describe("ConsoleCommandInvoker — one scanned dependency map drives every injection surface", () => {
        test("constructor DI and method injection resolve together: framework parameters by declared type name (scrambled order), services from the container", async () => {
            const fixture = await createScannedCommandFixture();

            const run = await invokeGenerateReport(fixture);

            expect(run.exitCode).toBe(0);
            expect(fixture.commandClass.capturedInvocations.length).toBe(1);

            const capture = captureAt(fixture, 0);

            // handle(input, methodRecorder, io, context): the framework
            // parameters land by declared type name even though a
            // container-resolved service sits between them.
            expect(capture.input).toBe(run.input);
            expect(capture.context).toBe(run.context);
            expect(capture.io).toBe(run.io);

            // this.io was bound by the invoker to the same instance the
            // method injection provided.
            expect(capture.boundIo).toBe(run.io);

            // Constructor DI: the repository was auto-resolved from the
            // scanned metadata and is usable inside handle().
            expect(capture.repository).toBeInstanceOf(fixture.repositoryConstructor);
            expect(capture.methodRecorder).toBeInstanceOf(fixture.recorderConstructor);
            expect(run.stdout()).toContain("generated 2 reports");
        });

        test("the request-scoped recorder is one instance per invocation — shared between constructor and handle(), fresh on the next run", async () => {
            const fixture = await createScannedCommandFixture();

            const firstRun = await invokeGenerateReport(fixture);
            const secondRun = await invokeGenerateReport(fixture);

            expect(firstRun.exitCode).toBe(0);
            expect(secondRun.exitCode).toBe(0);
            expect(fixture.commandClass.capturedInvocations.length).toBe(2);

            const firstInvocation = captureAt(fixture, 0);
            const secondInvocation = captureAt(fixture, 1);

            // Within one invocation, the constructor-injected recorder and
            // the method-injected recorder are the SAME request-scoped
            // instance — both resolutions rode one per-invocation store.
            expect(firstInvocation.methodRecorder).toBe(firstInvocation.constructorRecorder);
            expect(secondInvocation.methodRecorder).toBe(secondInvocation.constructorRecorder);

            // Across invocations the store is fresh, so the recorder is a
            // new instance — request-scoped state never leaks between runs.
            expect(secondInvocation.methodRecorder).not.toBe(firstInvocation.methodRecorder);
        });
    });
});
