import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";

import type { BunCommandRunner } from "../src/Contracts/BunCommandRunner";
import type { CommandOutput } from "../src/Contracts/CommandOutput";
import type { GitInspector } from "../src/Contracts/GitInspector";
import { CreateVoltisCommand } from "../src/CreateVoltisCommand";
import { ProjectName } from "../src/ProjectName";
import type { ChildCommandExit } from "../src/Types/ChildCommandExit";

/**
 * The set-up command as a whole, over the real starter in a temporary
 * folder, with fakes in place of Bun's child commands, git, the terminal
 * and the question it asks. It pins the order of the steps and what each
 * leaves behind, that a step which fails stops the rest and names what is
 * left to run by hand, that nothing is made for a name, a folder or an
 * option it refuses, and that `git init` is suggested only where git is
 * installed and the new folder is not already inside a repository.
 */

const TEMPLATE_ROOT = fileURLToPath(new URL("../template/", import.meta.url));

const CREATOR_VERSION = "0.4.2";

TemporaryFolders.installTeardown();

/** One Bun command the fake was asked to run, and whether `.env` was there when it was. */
type RecordedBunCall = {
    readonly command: string;
    readonly workingDirectory: string;
    readonly environmentFileExisted: boolean;
};

class FakeBunCommandRunner implements BunCommandRunner
{
    public readonly calls: RecordedBunCall[] = [];

    private readonly exits: ReadonlyMap<string, ChildCommandExit>;

    /** `exits` gives a command, such as `install`, an exit other than success. */
    public constructor(exits: Readonly<Record<string, ChildCommandExit>> = {})
    {
        this.exits = new Map(Object.entries(exits));
    }

    public async run(bunArguments: readonly string[], workingDirectory: string): Promise<ChildCommandExit>
    {
        const command = bunArguments.join(" ");

        this.calls.push({ command, workingDirectory, environmentFileExisted: existsSync(joinPath(workingDirectory, ".env")) });

        return this.exits.get(command) ?? { exitCode: 0, signalCode: null };
    }
}

class FakeGitInspector implements GitInspector
{
    public readonly inspectedFolders: string[] = [];

    private readonly installed: boolean;
    private readonly insideWorkTree: boolean;

    public constructor(options: { readonly installed: boolean; readonly insideWorkTree: boolean })
    {
        this.installed = options.installed;
        this.insideWorkTree = options.insideWorkTree;
    }

    public isInstalled(): boolean
    {
        return this.installed;
    }

    public async isInsideWorkTree(folderPath: string): Promise<boolean>
    {
        this.inspectedFolders.push(folderPath);

        return this.insideWorkTree;
    }
}

class RecordingOutput implements CommandOutput
{
    public readonly lines: string[] = [];
    public readonly errorLines: string[] = [];

    public line(text: string): void
    {
        this.lines.push(text);
    }

    public errorLine(text: string): void
    {
        this.errorLines.push(text);
    }

    public write(text: string): void
    {
        this.lines.push(text);
    }

    public writeError(text: string): void
    {
        this.errorLines.push(text);
    }
}

type CommandRun = {
    readonly exitCode: number;
    readonly workingDirectory: string;
    readonly bun: FakeBunCommandRunner;
    readonly git: FakeGitInspector;
    readonly output: RecordingOutput;
    readonly askedForName: number;
};

/** Runs the command in a new temporary folder, or the one given, with the fakes a case sets up. */
async function runCommand(commandLineArguments: readonly string[], options: {
    readonly workingDirectory?: string;
    readonly templateRoot?: string;
    readonly bunExits?: Readonly<Record<string, ChildCommandExit>>;
    readonly git?: { readonly installed: boolean; readonly insideWorkTree: boolean };
    readonly answer?: string | null;
} = {}): Promise<CommandRun>
{
    const workingDirectory = options.workingDirectory ?? await TemporaryFolders.create("voltis-create-voltis-command-");
    const bun = new FakeBunCommandRunner(options.bunExits);
    const git = new FakeGitInspector(options.git ?? { installed: true, insideWorkTree: false });
    const output = new RecordingOutput();
    let askedForName = 0;

    const exitCode = await new CreateVoltisCommand({
        templateRoot: options.templateRoot ?? TEMPLATE_ROOT,
        workingDirectory,
        creatorVersion: CREATOR_VERSION,
        bun,
        git,
        output,
        askForProjectName: () =>
        {
            askedForName++;

            return options.answer === undefined ? null : options.answer;
        },
    }).run(commandLineArguments);

    return { exitCode, workingDirectory, bun, git, output, askedForName };
}

function voltisEntryOf(applicationRoot: string): string
{
    return (JSON.parse(readFileSync(joinPath(applicationRoot, "package.json"), "utf-8")) as { dependencies: Record<string, string> }).dependencies["voltis"] ?? "";
}

/** The indented command lines the output lists, in order. */
function listedCommands(outputLines: readonly string[]): readonly string[]
{
    return outputLines.filter((text) => text.startsWith("  ")).map((text) => text.trim());
}

describe("CreateVoltisCommand", () =>
{
    describe("making an app", () =>
    {
        test("copies the starter, writes .env from .env.example, then runs bun install and bun voltis key:generate in the app's folder, in that order", async () =>
        {
            const run = await runCommand(["my-app"]);
            const applicationRoot = joinPath(run.workingDirectory, "my-app");

            expect(run.exitCode).toBe(0);
            expect(readFileSync(joinPath(applicationRoot, ".env"), "utf-8")).toBe(readFileSync(joinPath(applicationRoot, ".env.example"), "utf-8"));
            expect(run.bun.calls).toEqual([
                { command: "install", workingDirectory: applicationRoot, environmentFileExisted: true },
                { command: "voltis key:generate", workingDirectory: applicationRoot, environmentFileExisted: true },
            ]);
        });

        test("declares the patch releases of its own minor as the app's voltis entry", async () =>
        {
            const run = await runCommand(["my-app"]);

            expect(voltisEntryOf(joinPath(run.workingDirectory, "my-app"))).toBe("~0.4.0");
        });

        test("declares the file --voltis names, as file: and its absolute path", async () =>
        {
            const workingDirectory = await TemporaryFolders.create("voltis-create-voltis-command-");

            await writeFile(joinPath(workingDirectory, "voltis-0.4.2.tgz"), "packed", "utf-8");

            const run = await runCommand(["my-app", "--voltis", "voltis-0.4.2.tgz"], { workingDirectory });

            expect(voltisEntryOf(joinPath(workingDirectory, "my-app"))).toBe(`file:${joinPath(workingDirectory, "voltis-0.4.2.tgz")}`);
            expect(run.exitCode).toBe(0);
        });

        test("prints the folder it makes the app in, and what to run next: cd into it and bun run dev", async () =>
        {
            const run = await runCommand(["my-app"]);

            expect(run.output.lines[0]).toBe(`Creating a Voltis app in ${joinPath(run.workingDirectory, "my-app")}.`);
            expect(run.output.lines).toContain("Made my-app. To start it, run:");
            expect(listedCommands(run.output.lines)).toEqual(["cd my-app", "bun run dev"]);
            expect(run.output.lines).toContain("Signing in needs a Postgres database: the app's README.md says how to set one up.");
            expect(run.output.errorLines).toEqual([]);
        });

        test("makes the app in an empty folder of that name that already exists", async () =>
        {
            const workingDirectory = await TemporaryFolders.create("voltis-create-voltis-command-");

            await mkdir(joinPath(workingDirectory, "my-app"));

            const run = await runCommand(["my-app"], { workingDirectory });

            expect(run.exitCode).toBe(0);
            expect(existsSync(joinPath(workingDirectory, "my-app", "package.json"))).toBe(true);
        });

        test("asks for the name when none is given, and takes the answer without the spaces around it", async () =>
        {
            const run = await runCommand([], { answer: "  my-app  " });

            expect(run.askedForName).toBe(1);
            expect(run.exitCode).toBe(0);
            expect(existsSync(joinPath(run.workingDirectory, "my-app", "package.json"))).toBe(true);
        });

        test("never asks for the name when one is given", async () =>
        {
            const run = await runCommand(["my-app"]);

            expect(run.askedForName).toBe(0);
        });
    });

    describe("--no-install", () =>
    {
        test("writes .env, runs no Bun command, and lists the install and the key before bun run dev", async () =>
        {
            const run = await runCommand(["my-app", "--no-install"]);

            expect(run.exitCode).toBe(0);
            expect(existsSync(joinPath(run.workingDirectory, "my-app", ".env"))).toBe(true);
            expect(run.bun.calls).toEqual([]);
            expect(run.output.lines).toContain("Made my-app. To finish setting it up and start it, run:");
            expect(listedCommands(run.output.lines)).toEqual(["cd my-app", "bun install", "bun voltis key:generate", "bun run dev"]);
        });
    });

    describe("a step that fails", () =>
    {
        test("bun install failing stops the command before the key, keeps the app, and lists the steps left from the install", async () =>
        {
            const run = await runCommand(["my-app"], { bunExits: { "install": { exitCode: 1, signalCode: null } } });

            expect(run.exitCode).toBe(1);
            expect(run.bun.calls.map((call) => call.command)).toEqual(["install"]);
            expect(existsSync(joinPath(run.workingDirectory, "my-app", "package.json"))).toBe(true);
            expect(run.output.errorLines).toContain("bun install failed: it exited with code 1.");
            expect(run.output.errorLines).toContain(`The app is in ${joinPath(run.workingDirectory, "my-app")}. To finish setting it up, run:`);
            expect(listedCommands(run.output.errorLines)).toEqual(["cd my-app", "bun install", "bun voltis key:generate", "bun run dev"]);
            expect(run.output.lines.some((text) => text.startsWith("Made my-app"))).toBe(false);
        });

        test("bun voltis key:generate stopped by a signal names the signal, and lists only the key and bun run dev as left", async () =>
        {
            const run = await runCommand(["my-app"], { bunExits: { "voltis key:generate": { exitCode: null, signalCode: "SIGTERM" } } });

            expect(run.exitCode).toBe(1);
            expect(run.output.errorLines).toContain("bun voltis key:generate failed: it was stopped by SIGTERM.");
            expect(listedCommands(run.output.errorLines)).toEqual(["cd my-app", "bun voltis key:generate", "bun run dev"]);
        });

        test("a starter that cannot be copied stops the command before any step, and says the folder may hold part of it", async () =>
        {
            const workingDirectory = await TemporaryFolders.create("voltis-create-voltis-command-");
            const run = await runCommand(["my-app"], { workingDirectory, templateRoot: joinPath(workingDirectory, "no-starter-here") });

            expect(run.exitCode).toBe(1);
            expect(run.bun.calls).toEqual([]);
            expect(run.output.errorLines[0]?.startsWith("Copying the starter failed: ")).toBe(true);
            expect(run.output.errorLines[1]).toBe(`${joinPath(workingDirectory, "my-app")} may hold part of the starter. Remove it, then run the command again.`);
        });
    });

    describe("refusing, before anything is made", () =>
    {
        test("a name against the rule, with the rule", async () =>
        {
            const run = await runCommand(["../my-app"]);

            expect(run.exitCode).toBe(1);
            expect(run.output.errorLines).toEqual([`'../my-app' cannot be a project's name. ${ProjectName.RULE}`]);
            expect(readdirSync(run.workingDirectory)).toEqual([]);
        });

        test.each([
            ["no answer can be read", null],
            ["the answer is blank", "   "],
        ])("no name, when %s", async (_, answer) =>
        {
            const run = await runCommand([], { answer });

            expect(run.exitCode).toBe(1);
            expect(run.askedForName).toBe(1);
            expect(run.output.errorLines).toEqual(["No project name was given. Give one after the command, as in: bun create voltis my-app"]);
            expect(readdirSync(run.workingDirectory)).toEqual([]);
        });

        test("a folder of that name that holds something, leaving what it holds as it was", async () =>
        {
            const workingDirectory = await TemporaryFolders.create("voltis-create-voltis-command-");

            await mkdir(joinPath(workingDirectory, "my-app"));
            await writeFile(joinPath(workingDirectory, "my-app", "notes.txt"), "mine", "utf-8");

            const run = await runCommand(["my-app"], { workingDirectory });

            expect(run.exitCode).toBe(1);
            expect(run.output.errorLines).toEqual(["The folder my-app already exists and is not empty. Choose another name, or empty the folder."]);
            expect(readdirSync(joinPath(workingDirectory, "my-app"))).toEqual(["notes.txt"]);
        });

        test("a file of that name", async () =>
        {
            const workingDirectory = await TemporaryFolders.create("voltis-create-voltis-command-");

            await writeFile(joinPath(workingDirectory, "my-app"), "a file", "utf-8");

            const run = await runCommand(["my-app"], { workingDirectory });

            expect(run.exitCode).toBe(1);
            expect(run.output.errorLines).toEqual(["my-app already exists here, and is not a folder. Choose another name."]);
        });

        test("a --voltis value that is neither a version nor a file, before asking for a name", async () =>
        {
            const run = await runCommand(["--voltis", "latest"], { answer: "my-app" });

            expect(run.exitCode).toBe(1);
            expect(run.askedForName).toBe(0);
            expect(run.output.errorLines).toEqual(["--voltis names neither a version, such as 0.1.2, nor a file that exists: 'latest'."]);
        });

        test("a command line it cannot read, with the parser's reason", async () =>
        {
            const run = await runCommand(["my-app", "--no-instal"]);

            expect(run.exitCode).toBe(1);
            expect(run.output.errorLines).toEqual(["'--no-instal' is not an option of this command. Run it with --help to see its options."]);
            expect(readdirSync(run.workingDirectory)).toEqual([]);
        });
    });

    describe("suggesting git init", () =>
    {
        test("suggests it when git is installed and the app's folder is not inside a repository, having asked about that folder", async () =>
        {
            const run = await runCommand(["my-app"], { git: { installed: true, insideWorkTree: false } });

            expect(run.git.inspectedFolders).toEqual([joinPath(run.workingDirectory, "my-app")]);
            expect(run.output.lines).toContain("To keep the app in git, run git init in my-app.");
        });

        test("does not suggest it when the app's folder is already inside a repository", async () =>
        {
            const run = await runCommand(["my-app"], { git: { installed: true, insideWorkTree: true } });

            expect(run.output.lines.some((text) => text.includes("git init"))).toBe(false);
        });

        test("does not suggest it, or ask about any folder, when git is not installed", async () =>
        {
            const run = await runCommand(["my-app"], { git: { installed: false, insideWorkTree: false } });

            expect(run.git.inspectedFolders).toEqual([]);
            expect(run.output.lines.some((text) => text.includes("git init"))).toBe(false);
        });

        test("does not suggest it after a step that failed", async () =>
        {
            const run = await runCommand(["my-app"], { bunExits: { "install": { exitCode: 1, signalCode: null } } });

            expect(run.git.inspectedFolders).toEqual([]);
            expect([...run.output.lines, ...run.output.errorLines].some((text) => text.includes("git init"))).toBe(false);
        });
    });

    describe("help and version", () =>
    {
        test("--help prints the usage and every option, makes nothing and exits 0", async () =>
        {
            const run = await runCommand(["--help"]);
            const usage = run.output.lines.join("\n");

            expect(run.exitCode).toBe(0);
            expect(usage.startsWith("Usage: bun create voltis [name] [options]")).toBe(true);

            for (const option of ["--no-install", "--voltis <value>", "-h, --help", "-v, --version"])
            {
                expect(usage).toContain(option);
            }

            expect(readdirSync(run.workingDirectory)).toEqual([]);
        });

        test("--version prints the command's own version and exits 0", async () =>
        {
            const run = await runCommand(["--version"]);

            expect(run.exitCode).toBe(0);
            expect(run.output.lines).toEqual([CREATOR_VERSION]);
        });
    });

    describe("text from outside the command", () =>
    {
        test("a refused value is printed without its control characters", async () =>
        {
            const run = await runCommand(["--voltis", "x\x1B]0;title\x07y"]);

            expect(run.output.errorLines).toEqual(["--voltis names neither a version, such as 0.1.2, nor a file that exists: 'x]0;titley'."]);
        });

        test("the folder the app is made in is printed without the control characters its path holds", async () =>
        {
            const workingDirectory = joinPath(await TemporaryFolders.create("voltis-create-voltis-command-"), "work\x1B[2Jfolder");

            await mkdir(workingDirectory);

            const run = await runCommand(["my-app", "--no-install"], { workingDirectory });

            expect(run.exitCode).toBe(0);
            expect(run.output.lines[0]).toBe(`Creating a Voltis app in ${joinPath(workingDirectory.replace("\x1B", ""), "my-app")}.`);
        });
    });
});
