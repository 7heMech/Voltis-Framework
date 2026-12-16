import { copyFile, constants as fileSystemConstants } from "node:fs/promises";
import { readdirSync, statSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";

import { CommandLineParser } from "./CommandLineParser";
import { ProjectName } from "./ProjectName";
import { TemplateCopier } from "./TemplateCopier";
import { TerminalTextSanitiser } from "./TerminalTextSanitiser";
import { VoltisDependency } from "./VoltisDependency";
import type { CommandLineRequest } from "./Types/CommandLineRequest";
import type { CreateVoltisCommandDependencies } from "./Types/CreateVoltisCommandDependencies";
import type { Reading } from "./Types/Reading";
import type { SetUpStep, SetUpStepOutcome } from "./Types/SetUpStep";
import type { TargetFolderState } from "./Types/TargetFolderState";

/**
 * `create-voltis`, which `bun create voltis` runs: it makes a new Voltis
 * app in a folder named after the project.
 *
 * In order, it reads the project's name from its argument or asks for
 * it, copies the starter, writes `.env` from `.env.example`, runs
 * `bun install` and then `bun voltis key:generate`, and prints what to run
 * next. `--no-install` leaves the install and the key to the developer,
 * since the key cannot be set before the framework is installed, and
 * prints both as steps. A step that fails stops the command, which says
 * which step failed and prints the steps left to run by hand.
 *
 * It suggests `git init` when git is installed and the new folder is not
 * already inside a repository. It never runs git itself.
 *
 * It returns the exit code: `0` for an app that was made, for `--help`
 * and for `--version`, and `1` for anything it refused or could not
 * finish.
 */
export class CreateVoltisCommand
{
    private static readonly USAGE: string = [
        "Usage: bun create voltis [name] [options]",
        "",
        "Makes a Voltis app in a new folder called <name>, and asks for the name when",
        "none is given. It copies the starter, writes .env from .env.example, installs",
        "the dependencies and sets the app's key.",
        "",
        ProjectName.RULE,
        "",
        "Options:",
        "  --no-install      Leave installing the dependencies and setting the key to you",
        "  --voltis <value>  The version of voltis to install, or the path of a packed voltis file",
        "  -h, --help        Show this help",
        "  -v, --version     Show the version of create-voltis",
    ].join("\n");

    private readonly dependencies: CreateVoltisCommandDependencies;

    public constructor(dependencies: CreateVoltisCommandDependencies)
    {
        this.dependencies = dependencies;
    }

    public async run(commandLineArguments: readonly string[]): Promise<number>
    {
        const request = CommandLineParser.parse(commandLineArguments);

        switch (request.kind)
        {
            case "help":
                this.dependencies.output.line(CreateVoltisCommand.USAGE);

                return 0;

            case "version":
                this.dependencies.output.line(this.dependencies.creatorVersion);

                return 0;

            case "refused":
                return this.refuse(request.reason);

            case "create":
                return await this.create(request);
        }
    }

    private async create(request: Extract<CommandLineRequest, { kind: "create" }>): Promise<number>
    {
        const voltisSpecifier = this.readVoltisSpecifier(request.voltisSource);

        if (voltisSpecifier.outcome === "refused")
        {
            return this.refuse(voltisSpecifier.reason);
        }

        const givenName = request.projectName ?? this.dependencies.askForProjectName()?.trim() ?? "";

        if (givenName === "")
        {
            return this.refuse("No project name was given. Give one after the command, as in: bun create voltis my-app");
        }

        const projectNameReading = ProjectName.read(givenName);

        if (projectNameReading.outcome === "refused")
        {
            return this.refuse(projectNameReading.reason);
        }

        const projectName = projectNameReading.value;
        const targetRoot = resolvePath(this.dependencies.workingDirectory, projectName.value);
        const targetFolder = CreateVoltisCommand.readTargetFolder(CreateVoltisCommand.stateOf(targetRoot), projectName);

        if (targetFolder.outcome === "refused")
        {
            return this.refuse(targetFolder.reason);
        }

        this.dependencies.output.line(`Creating a Voltis app in ${TerminalTextSanitiser.sanitise(targetRoot)}.`);
        this.dependencies.output.line("");

        try
        {
            await new TemplateCopier(this.dependencies.templateRoot).copyInto(targetRoot, projectName, voltisSpecifier.value);
        }
        catch (copyFailure)
        {
            this.dependencies.output.errorLine(`Copying the starter failed: ${TerminalTextSanitiser.sanitiseMultiline(CreateVoltisCommand.messageOf(copyFailure))}`);
            this.dependencies.output.errorLine(`${TerminalTextSanitiser.sanitise(targetRoot)} may hold part of the starter. Remove it, then run the command again.`);

            return 1;
        }

        this.dependencies.output.line("Copied the starter.");

        return await this.setUp(targetRoot, projectName, request.shouldInstall);
    }

    /** Runs the steps after the copy, then prints what to run next, or what is left after a step that failed. */
    private async setUp(targetRoot: string, projectName: ProjectName, shouldInstall: boolean): Promise<number>
    {
        const environmentStep = this.environmentFileStep(targetRoot);
        const installStep = this.bunStep(["install"], "Installing the dependencies: bun install", "Installed the dependencies.", targetRoot);
        const keyStep = this.bunStep(["voltis", "key:generate"], "Setting the app's key: bun voltis key:generate", "Set the app's key in .env.", targetRoot);
        const stepsToRun = shouldInstall ? [environmentStep, installStep, keyStep] : [environmentStep];
        const stepsLeftToTheDeveloper = shouldInstall ? [] : [installStep, keyStep];

        for (const [stepIndex, step] of stepsToRun.entries())
        {
            this.dependencies.output.line(step.startMessage);

            const stepOutcome = await step.perform();

            if (stepOutcome.outcome === "failed")
            {
                this.reportFailedStep(step, stepOutcome.detail, targetRoot, projectName, stepsToRun.slice(stepIndex));

                return 1;
            }

            this.dependencies.output.line(step.doneMessage);
        }

        this.dependencies.output.line("");
        this.dependencies.output.line(shouldInstall
            ? `Made ${projectName.value}. To start it, run:`
            : `Made ${projectName.value}. To finish setting it up and start it, run:`);
        this.printCommands(projectName, stepsLeftToTheDeveloper, (text) => this.dependencies.output.line(text));
        this.dependencies.output.line("Then open the address bun run dev prints.");
        this.dependencies.output.line("Signing in needs a Postgres database: the app's README.md says how to set one up.");

        if (await this.shouldSuggestGitInit(targetRoot))
        {
            this.dependencies.output.line("");
            this.dependencies.output.line(`To keep the app in git, run git init in ${projectName.value}.`);
        }

        return 0;
    }

    private environmentFileStep(targetRoot: string): SetUpStep
    {
        return {
            startMessage: "Writing .env from .env.example.",
            doneMessage: "Wrote .env.",
            handCommand: "cp .env.example .env",
            perform: async () =>
            {
                try
                {
                    await copyFile(joinPath(targetRoot, ".env.example"), joinPath(targetRoot, ".env"), fileSystemConstants.COPYFILE_EXCL);

                    return { outcome: "completed" };
                }
                catch (copyFailure)
                {
                    return { outcome: "failed", detail: CreateVoltisCommand.messageOf(copyFailure) };
                }
            },
        };
    }

    private bunStep(bunArguments: readonly string[], startMessage: string, doneMessage: string, targetRoot: string): SetUpStep
    {
        return {
            startMessage,
            doneMessage,
            handCommand: ["bun", ...bunArguments].join(" "),
            perform: async (): Promise<SetUpStepOutcome> =>
            {
                const childExit = await this.dependencies.bun.run(bunArguments, targetRoot);

                if (childExit.exitCode === 0)
                {
                    return { outcome: "completed" };
                }

                return {
                    outcome: "failed",
                    detail: childExit.exitCode === null
                        ? `it was stopped by ${childExit.signalCode ?? "a signal"}`
                        : `it exited with code ${childExit.exitCode}`,
                };
            },
        };
    }

    private reportFailedStep(
        failedStep: SetUpStep,
        detail: string,
        targetRoot: string,
        projectName: ProjectName,
        stepsLeft: readonly SetUpStep[]
    ): void
    {
        const writeErrorLine = (text: string): void => this.dependencies.output.errorLine(text);

        writeErrorLine("");
        writeErrorLine(`${failedStep.handCommand} failed: ${TerminalTextSanitiser.sanitiseMultiline(detail)}.`);
        writeErrorLine("");
        writeErrorLine(`The app is in ${TerminalTextSanitiser.sanitise(targetRoot)}. To finish setting it up, run:`);
        this.printCommands(projectName, stepsLeft, writeErrorLine);
    }

    /** `cd` into the app, the steps given, and `bun run dev`, indented, with a blank line before and after. */
    private printCommands(projectName: ProjectName, steps: readonly SetUpStep[], writeLine: (text: string) => void): void
    {
        writeLine("");

        for (const command of [`cd ${projectName.value}`, ...steps.map((step) => step.handCommand), "bun run dev"])
        {
            writeLine(`  ${command}`);
        }

        writeLine("");
    }

    private async shouldSuggestGitInit(targetRoot: string): Promise<boolean>
    {
        if (this.dependencies.git.isInstalled() === false)
        {
            return false;
        }

        return await this.dependencies.git.isInsideWorkTree(targetRoot) === false;
    }

    private readVoltisSpecifier(voltisSource: string | null): Reading<string>
    {
        if (voltisSource === null)
        {
            return { outcome: "accepted", value: VoltisDependency.rangeForCreatorVersion(this.dependencies.creatorVersion) };
        }

        return VoltisDependency.fromOption(voltisSource, this.dependencies.workingDirectory);
    }

    private refuse(reason: string): number
    {
        this.dependencies.output.errorLine(TerminalTextSanitiser.sanitise(reason));

        return 1;
    }

    private static stateOf(targetRoot: string): TargetFolderState
    {
        const targetStats = statSync(targetRoot, { throwIfNoEntry: false });

        if (targetStats === undefined)
        {
            return "absent";
        }

        if (targetStats.isDirectory() === false)
        {
            return "not-a-folder";
        }

        return readdirSync(targetRoot).length === 0 ? "empty-folder" : "folder-with-entries";
    }

    /** Accepts a new folder or an empty one, and refuses anything else at that path. */
    private static readTargetFolder(targetState: TargetFolderState, projectName: ProjectName): Reading<TargetFolderState>
    {
        switch (targetState)
        {
            case "absent":
            case "empty-folder":
                return { outcome: "accepted", value: targetState };

            case "folder-with-entries":
                return { outcome: "refused", reason: `The folder ${projectName.value} already exists and is not empty. Choose another name, or empty the folder.` };

            case "not-a-folder":
                return { outcome: "refused", reason: `${projectName.value} already exists here, and is not a folder. Choose another name.` };
        }
    }

    private static messageOf(failure: unknown): string
    {
        return failure instanceof Error ? failure.message : String(failure);
    }
}
