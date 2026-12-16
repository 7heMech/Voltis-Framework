import { join as joinPath } from "node:path";
import type { CompilerRunResult } from "./Types/CompilerRunResult";

/**
 * Runs the TypeScript compiler (`tsc`) once, as a separate process, and
 * reports how the run ended.
 *
 * `tsc` is the same compiler that `bun run typecheck` uses. This class
 * is not a second type-checker. It starts `tsc` on one project file (a
 * `tsconfig.json`), waits for it to finish, and reads what it printed.
 * The result is `succeeded`, or `failed` with the lines `tsc` printed.
 *
 * Two classes use it:
 *
 * - `DeclarationBuild`, where `tsc` writes the declaration files.
 * - `DeclarationCheck`, where `tsc` type-checks the tests against those
 *   files.
 *
 * `tsc` runs under Node here, as it does for `bun run typecheck`, and
 * with the same memory limit. A check of the whole framework needs more
 * memory than Node gives by default. The caller names the
 * `node_modules` folder, so the `tsc` that runs is the one the
 * framework is type-checked with.
 *
 * The files of this folder import each other by relative path.
 * `#voltis/*` names the framework's source under `src/`, and release
 * tooling is not part of that source.
 */
export class CompilerRun
{
    private static readonly HEAP_LIMIT_MEGABYTES: number = 4096;

    public constructor(private readonly nodeModulesPath: string)
    {
    }

    public async run(projectFilePath: string): Promise<CompilerRunResult>
    {
        const compilerProcess = Bun.spawn(
            [
                "node",
                `--max-old-space-size=${CompilerRun.HEAP_LIMIT_MEGABYTES}`,
                joinPath(this.nodeModulesPath, "typescript", "bin", "tsc"),
                "--project",
                projectFilePath,
                "--pretty",
                "false",
            ],
            { stdout: "pipe", stderr: "pipe" }
        );
        const [exitCode, printedOutput, printedErrors] = await Promise.all([
            compilerProcess.exited,
            new Response(compilerProcess.stdout).text(),
            new Response(compilerProcess.stderr).text(),
        ]);

        if (exitCode === 0)
        {
            return { outcome: "succeeded" };
        }

        const printedLines = CompilerRun.nonEmptyLinesOf(`${printedOutput}\n${printedErrors}`);

        if (printedLines.length === 0)
        {
            return {
                outcome: "failed",
                diagnostics: [`The TypeScript compiler exited with code ${exitCode} and printed nothing.`],
            };
        }

        return { outcome: "failed", diagnostics: printedLines };
    }

    private static nonEmptyLinesOf(printedText: string): readonly string[]
    {
        return printedText
            .split("\n")
            .map((printedLine) => printedLine.trimEnd())
            .filter((printedLine) => printedLine.length > 0);
    }
}
