import { beforeEach, describe, expect, test } from "bun:test";

import { OptionalLibraryImporter } from "@voltis/modules/Console/Io/OptionalLibraryImporter";
import { ProgressBar, type ProgressFallbackWriters } from "@voltis/modules/Console/Io/ProgressBar";
import { Spinner, type SpinnerFallbackWriters } from "@voltis/modules/Console/Io/Spinner";
import { TaskList, TaskListRenderMode, type TaskListFallbackWriters } from "@voltis/modules/Console/Io/TaskList";
import { VoltisBanner } from "@voltis/modules/Console/Io/VoltisBanner";
import { ConsolePrompter } from "@voltis/modules/Console/Prompts/ConsolePrompter";

/**
 * The broken-library policy, proven at every lazy-import site: a
 * present-but-broken UX package must degrade to plain output (a
 * cosmetic library never takes a command down) AND surface one warning
 * naming the package — never an empty-catch silent swallow. Each site
 * exposes an injectable importer seam, so no module mocking is needed
 * and the genuinely-installed packages stay untouched for other suites.
 *
 * The absent-package half (silent degradation — the designed
 * production-external path) is owned by OptionalLibraryImporter.test.ts;
 * these cases inject NON-resolve failures, the kind that must warn.
 */
function brokenImporter<ModuleType>(reason: string): () => Promise<ModuleType>
{
    return () => Promise.reject(new Error(reason));
}

type RecordedOutput = {
    readonly lines: string[];
    readonly warnings: string[];
};

function createRecordedOutput(): RecordedOutput
{
    return { lines: [], warnings: [] };
}

beforeEach(() => {
    OptionalLibraryImporter.resetReportedPackagesForTesting();
});

describe("lazy-library degradation — present-but-broken packages warn and fall back", () => {
    describe("Spinner", () => {
        function createWriters(output: RecordedOutput): SpinnerFallbackWriters
        {
            return {
                writeStart: (text) => { output.lines.push(`start:${text}`); },
                writeSucceed: (text) => { output.lines.push(`succeed:${text}`); },
                writeFail: (text) => { output.lines.push(`fail:${text}`); },
                writeWarning: (text) => { output.warnings.push(text); },
            };
        }

        test("a broken ora import warns once naming the package and degrades to plain-line mode", async () => {
            const output = createRecordedOutput();

            const spinner = await Spinner.start(
                "Deploying",
                true,
                createWriters(output),
                brokenImporter("ora exploded at import time")
            );
            spinner.succeed();

            expect(output.warnings).toHaveLength(1);
            expect(output.warnings[0]).toContain("'ora'");
            expect(output.warnings[0]).toContain("ora exploded at import time");
            expect(output.lines).toEqual(["start:Deploying...", "succeed:Deploying"]);
        });

        test("two spinners over the same broken package warn once between them — the dedupe holds end to end", async () => {
            const output = createRecordedOutput();
            const writers = createWriters(output);

            await Spinner.start("One", true, writers, brokenImporter("boom"));
            await Spinner.start("Two", true, writers, brokenImporter("boom"));

            expect(output.warnings).toHaveLength(1);
        });

        test("an ora module that loads but fails to start warns with the start-failure message and still degrades", async () => {
            const output = createRecordedOutput();
            const throwingOraModule = {
                default: () => { throw new Error("no TTY handle"); },
            } as unknown as typeof import("ora");

            const spinner = await Spinner.start(
                "Deploying",
                true,
                createWriters(output),
                () => Promise.resolve(throwingOraModule)
            );
            spinner.fail("Deploy failed");

            expect(output.warnings).toHaveLength(1);
            expect(output.warnings[0]).toContain("'ora' spinner failed to start");
            expect(output.warnings[0]).toContain("no TTY handle");
            expect(output.lines).toEqual(["start:Deploying...", "fail:Deploy failed"]);
        });
    });

    describe("ProgressBar", () => {
        function createWriters(output: RecordedOutput): ProgressFallbackWriters
        {
            return {
                writeStart: (text) => { output.lines.push(`start:${text}`); },
                writeFinish: (text) => { output.lines.push(`finish:${text}`); },
                writeWarning: (text) => { output.warnings.push(text); },
            };
        }

        test("a broken cli-progress import warns once naming the package and degrades to start/finish lines", async () => {
            const output = createRecordedOutput();

            const bar = await ProgressBar.start(
                3,
                "Migrating",
                true,
                createWriters(output),
                brokenImporter("cli-progress exploded")
            );
            bar.advance(3);
            bar.finish();

            expect(output.warnings).toHaveLength(1);
            expect(output.warnings[0]).toContain("'cli-progress'");
            expect(output.warnings[0]).toContain("cli-progress exploded");
            expect(output.lines).toEqual(["start:Migrating (0/3)", "finish:Migrating (3/3)"]);
        });

        test("a cli-progress module that loads but fails to construct the bar warns and degrades", async () => {
            const output = createRecordedOutput();
            const throwingProgressModule = {
                SingleBar: class BrokenSingleBar
                {
                    public constructor()
                    {
                        throw new Error("terminal capabilities unavailable");
                    }
                },
                Presets: { shades_classic: {} },
            } as unknown as typeof import("cli-progress");

            const bar = await ProgressBar.start(
                2,
                "Seeding",
                true,
                createWriters(output),
                () => Promise.resolve(throwingProgressModule)
            );
            bar.finish();

            expect(output.warnings).toHaveLength(1);
            expect(output.warnings[0]).toContain("'cli-progress' bar failed to start");
            expect(output.warnings[0]).toContain("terminal capabilities unavailable");
            expect(output.lines).toEqual(["start:Seeding (0/2)", "finish:Seeding (2/2)"]);
        });
    });

    describe("TaskList", () => {
        function createWriters(output: RecordedOutput): TaskListFallbackWriters
        {
            return {
                writeStep: (title) => { output.lines.push(`step:${title}`); },
                writeSucceed: (title) => { output.lines.push(`succeed:${title}`); },
                writeFail: (title) => { output.lines.push(`fail:${title}`); },
                writeSkip: (title, reason) => { output.lines.push(`skip:${title}(${reason})`); },
                writeWarning: (text) => { output.warnings.push(text); },
            };
        }

        test("a broken listr2 import warns once and runs the tasks through the sequential fallback in order", async () => {
            const output = createRecordedOutput();
            const executionOrder: string[] = [];

            await TaskList.run(
                [
                    { title: "First", task: async () => { executionOrder.push("first"); } },
                    { title: "Second", task: async () => { executionOrder.push("second"); } },
                ],
                TaskListRenderMode.Simple,
                createWriters(output),
                brokenImporter("listr2 exploded")
            );

            expect(output.warnings).toHaveLength(1);
            expect(output.warnings[0]).toContain("'listr2'");
            expect(executionOrder).toEqual(["first", "second"]);
        });
    });

    describe("ConsolePrompter", () => {
        test("a broken clack import warns once and prompts fall back to non-interactive semantics — the declared default answers", async () => {
            const warnings: string[] = [];
            const prompter = new ConsolePrompter(
                true,
                (message) => { warnings.push(message); },
                brokenImporter("clack exploded")
            );

            const answer = await prompter.ask("Which queue?", { default: "redis" });

            expect(answer).toBe("redis");
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("'@clack/prompts'");
            expect(warnings[0]).toContain("clack exploded");
        });
    });

    describe("VoltisBanner", () => {
        test("a broken figlet import warns once and the banner is skipped (null render)", async () => {
            const warnings: string[] = [];
            const banner = new VoltisBanner(
                (message) => { warnings.push(message); },
                brokenImporter("figlet exploded")
            );

            expect(await banner.render()).toBeNull();
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("'figlet'");
            expect(warnings[0]).toContain("figlet exploded");
        });

        test("a figlet module that loads but fails to render warns with the render-failure message and skips the banner", async () => {
            const warnings: string[] = [];
            const throwingFigletModule = {
                default: {
                    textSync: () => { throw new Error("Standard font missing"); },
                },
            } as unknown as typeof import("figlet");

            const banner = new VoltisBanner(
                (message) => { warnings.push(message); },
                () => Promise.resolve(throwingFigletModule)
            );

            expect(await banner.render()).toBeNull();
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("'figlet' banner failed to render");
            expect(warnings[0]).toContain("Standard font missing");
        });
    });
});
