import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import { EditorDefinitionCheck } from "./EditorDefinitionCheck";
import { InstalledAppCheckError } from "./Errors/InstalledAppCheckError";
import { PackageBuilder } from "./PackageBuilder";
import { ServedStarterCheck } from "./ServedStarterCheck";
import type { CheckFolderLayout } from "./Types/CheckFolderLayout";
import type { InstalledAppCheckOptions } from "./Types/InstalledAppCheckOptions";
import type { InstalledAppCheckResult } from "./Types/InstalledAppCheckResult";
import type { InstalledAppCheckStep } from "./Types/InstalledAppCheckStep";

/**
 * What `bun run check:release` runs: the two files a release
 * publishes, used as a developer uses them, from building them to the
 * built app answering its pages. In order:
 *
 * 1. It builds `voltis` and `create-voltis` into their `dist/` folders,
 *    as `bun run build:package` does.
 * 2. It installs `create-voltis` from its file into an empty folder, and
 *    runs the command it installs, with `--voltis` naming the framework's
 *    file. The command copies the starter, installs the app's
 *    dependencies, `voltis` from that file and the rest from the
 *    registry, and sets the app's key.
 * 3. In the new app, it runs both type-checks, checks that an editor
 *    follows a framework class to its source in the installed package,
 *    and runs `bun run build`.
 * 4. It serves the built app as a deploy runs it, in production, and
 *    checks what it answers (`ServedStarterCheck`).
 *
 * The first step that fails ends the check, which hands back the step
 * and what it found, and keeps the check's folder so the app can be
 * looked at. A check that passes removes the folder. Either way, every
 * process the check started has been stopped. The app's dependencies
 * come from the registry, so the check needs the network, and no test
 * suite runs it.
 *
 * The built files are copied into the check's folder before they are
 * installed, so each run installs from a path no earlier run used, and
 * nothing Bun kept from an earlier install of a file at the same path
 * can stand in for the new one. The files left in the two `dist/`
 * folders are the ones the check used.
 */
export class InstalledAppCheck
{
    public static readonly displayName: string = "InstalledAppCheck";

    private static readonly WORK_FOLDER_PREFIX: string = "voltis-installed-app-check-";

    private static readonly APPLICATION_NAME: string = "my-app";

    /** The longest `create-voltis` may take: it installs the app's dependencies from the registry. */
    private static readonly CREATE_TIMEOUT_MS: number = 300_000;

    /** The longest an install of `create-voltis`, a type-check or a build of the app may take. */
    private static readonly COMMAND_TIMEOUT_MS: number = 180_000;

    /** The longest the built app may take to start serving. */
    private static readonly SERVER_READY_TIMEOUT_MS: number = 30_000;

    /** The bundle `bun run build` writes, which the starter's `start` script runs. */
    private static readonly BUNDLE_ENTRY: string = "dist/main.compiled.js";

    /** The settings the built app is served with, over its `.env`: a deploy's, on a port the system chooses. */
    private static readonly PRODUCTION_SETTINGS: Readonly<Record<string, string>> = {
        APP_ENV: "production",
        APP_DEBUG: "false",
        APP_HOSTNAME: "127.0.0.1",
        APP_PORT: "0",
    };

    public constructor(private readonly options: InstalledAppCheckOptions)
    {
    }

    public async run(): Promise<InstalledAppCheckResult>
    {
        const layout = InstalledAppCheck.layoutIn(
            await realpath(await mkdtemp(joinPath(tmpdir(), InstalledAppCheck.WORK_FOLDER_PREFIX)))
        );

        try
        {
            for (const step of this.stepsIn(layout))
            {
                const stepStartedAtMs = performance.now();

                this.options.reporter.stepStarted(step.description);

                try
                {
                    await step.perform();
                }
                catch (stepFailure)
                {
                    return {
                        outcome: "failed",
                        failedStep: step.description,
                        detail: stepFailure instanceof Error ? stepFailure.message : String(stepFailure),
                        workFolderPath: layout.workFolderPath,
                    };
                }

                this.options.reporter.stepPassed(performance.now() - stepStartedAtMs);
            }
        }
        finally
        {
            await SubprocessApp.terminateAll();
        }

        await rm(layout.workFolderPath, { recursive: true, force: true });

        return { outcome: "passed" };
    }

    private static layoutIn(workFolderPath: string): CheckFolderLayout
    {
        return {
            workFolderPath: workFolderPath,
            voltisArchivePath: joinPath(workFolderPath, "packed", "voltis.tgz"),
            createVoltisArchivePath: joinPath(workFolderPath, "packed", "create-voltis.tgz"),
            installerPath: joinPath(workFolderPath, "installer"),
            applicationRoot: joinPath(workFolderPath, InstalledAppCheck.APPLICATION_NAME),
        };
    }

    private stepsIn(layout: CheckFolderLayout): readonly InstalledAppCheckStep[]
    {
        return [
            {
                description: "Building voltis and create-voltis into their dist/ folders, as bun run build:package does",
                perform: async () => await this.buildBothPackages(layout),
            },
            {
                description: "Installing create-voltis from its file into an empty folder: bun add",
                perform: async () => await this.installCreateVoltis(layout),
            },
            {
                description: `Making ${InstalledAppCheck.APPLICATION_NAME} with create-voltis, which installs voltis from its file and sets the app's key`,
                perform: async () => await this.makeApplication(layout),
            },
            {
                description: "Type-checking the app's server: bun run typecheck:server",
                perform: async () => await this.runApplicationScript(layout, "typecheck:server"),
            },
            {
                description: "Type-checking the app's front end: bun run typecheck:resources",
                perform: async () => await this.runApplicationScript(layout, "typecheck:resources"),
            },
            {
                description: "Following a framework class from the app's code to its source in node_modules/voltis, as an editor does",
                perform: async () => await this.checkEditorDefinition(layout),
            },
            {
                description: "Building the app: bun run build",
                perform: async () => await this.runApplicationScript(layout, "build"),
            },
            {
                description: "Serving the built app in production and requesting /, /sign-in, a page no route has, /data/welcome and /favicon.ico",
                perform: async () => await this.serveBuiltApplication(layout),
            },
        ];
    }

    /** Builds both files, and copies each into the check's folder. */
    private async buildBothPackages(layout: CheckFolderLayout): Promise<void>
    {
        await mkdir(joinPath(layout.workFolderPath, "packed"));
        await this.buildPackage("voltis", PackageBuilder.forFramework(this.options.frameworkRootPath), layout.voltisArchivePath);
        await this.buildPackage("create-voltis", PackageBuilder.forCreateVoltis(this.options.createVoltisRootPath), layout.createVoltisArchivePath);
    }

    private async buildPackage(packageName: string, builder: PackageBuilder, copyPath: string): Promise<void>
    {
        const buildResult = await builder.build();

        switch (buildResult.outcome)
        {
            case "built":
                await copyFile(buildResult.archiveFilePath, copyPath);
                return;

            case "untracked-files-packed":
                throw new InstalledAppCheckError(
                    `${packageName} was not built: git does not track these files, which a pack would take:\n${buildResult.untrackedFiles.join("\n")}`
                );

            case "declarations-not-built":
                throw new InstalledAppCheckError(
                    `${packageName} was not built: its declaration files could not be built from the files that ship:\n${buildResult.diagnostics.join("\n")}`
                );

            default:
            {
                const unhandledResult: never = buildResult;

                throw new Error(`The package build ended in a way this check has no report for: ${JSON.stringify(unhandledResult)}`);
            }
        }
    }

    private async installCreateVoltis(layout: CheckFolderLayout): Promise<void>
    {
        await mkdir(layout.installerPath);
        await writeFile(
            joinPath(layout.installerPath, "package.json"),
            JSON.stringify({ name: "create-voltis-installer", private: true }),
            "utf-8"
        );

        const install = await SubprocessApp.runToExit(layout.installerPath, {
            bunCommand: "add",
            arguments: [layout.createVoltisArchivePath],
            exitTimeoutMs: InstalledAppCheck.COMMAND_TIMEOUT_MS,
        });

        install.expectExitCode(0);
    }

    /**
     * Runs the `create-voltis` the installer holds from the check's own
     * folder, so the app is made beside the installer rather than inside
     * it, where it could resolve a package from the installer's
     * `node_modules`.
     */
    private async makeApplication(layout: CheckFolderLayout): Promise<void>
    {
        const command = await SubprocessApp.start(layout.workFolderPath, {
            executable: joinPath("installer", "node_modules", ".bin", "create-voltis"),
            arguments: [InstalledAppCheck.APPLICATION_NAME, "--voltis", layout.voltisArchivePath],
            readiness: { kind: "spawned" },
        });
        const creation = await command.waitForFinishedRun(InstalledAppCheck.CREATE_TIMEOUT_MS);

        creation.expectExitCode(0);
    }

    private async runApplicationScript(layout: CheckFolderLayout, scriptName: string): Promise<void>
    {
        const scriptRun = await SubprocessApp.runToExit(layout.applicationRoot, {
            bunCommand: "run",
            arguments: [scriptName],
            exitTimeoutMs: InstalledAppCheck.COMMAND_TIMEOUT_MS,
        });

        scriptRun.expectExitCode(0);
    }

    private async checkEditorDefinition(layout: CheckFolderLayout): Promise<void>
    {
        const installedFrameworkPath = await realpath(joinPath(layout.applicationRoot, "node_modules", "voltis"));
        const editorCheck = await new EditorDefinitionCheck(layout.applicationRoot, installedFrameworkPath).check();

        if (editorCheck.outcome === "failed")
        {
            throw new InstalledAppCheckError(editorCheck.reason);
        }
    }

    /** Serves the bundle as the starter's `start` script runs it, checks its answers, then stops it. */
    private async serveBuiltApplication(layout: CheckFolderLayout): Promise<void>
    {
        // In production the server's lines are written as JSON, so the
        // address is read from the status file it writes once it binds.
        const server = await SubprocessApp.start(layout.applicationRoot, {
            entry: InstalledAppCheck.BUNDLE_ENTRY,
            env: InstalledAppCheck.PRODUCTION_SETTINGS,
            readiness: { kind: "status-file" },
            readyTimeoutMs: InstalledAppCheck.SERVER_READY_TIMEOUT_MS,
        });

        try
        {
            await new ServedStarterCheck(server, layout.applicationRoot, InstalledAppCheck.APPLICATION_NAME).checkAnswers();
        }
        finally
        {
            await server.terminate();
        }
    }
}
