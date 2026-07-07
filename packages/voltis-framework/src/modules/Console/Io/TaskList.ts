import { OptionalLibraryImporter } from "@voltis/modules/Console/Io/OptionalLibraryImporter";

/**
 * One step in a multi-step task sequence rendered by `io.tasks()`.
 * `skip` returning a string skips the step with that reason.
 */
export type ConsoleTask = {
    readonly title: string;
    readonly task: () => Promise<void>;
    readonly skip?: () => string | false;
};

/**
 * How the sequence renders: `decorated` is listr2's animated renderer,
 * `simple` its line-per-state renderer (styled TTY output without
 * animation), `plain` bypasses the library and writes one palette line
 * per state — the ANSI-off mode, because listr2's renderers colour
 * their output regardless of the run's ANSI preference — and `silent`
 * (`--quiet`) is the plain loop with the noise verbs suppressed. In
 * every mode steps run in order, skips are honoured, and the first
 * failure still throws; under silent a failing step still reports on
 * stderr through the io error verb, because quiet silences noise,
 * never failures.
 */
export const TaskListRenderMode = {
    Decorated: "decorated",
    Simple: "simple",
    Plain: "plain",
    Silent: "silent",
} as const;

export type TaskListRenderMode = (typeof TaskListRenderMode)[keyof typeof TaskListRenderMode];

export type TaskListFallbackWriters = {
    readonly writeStep: (title: string) => void;
    readonly writeSucceed: (title: string) => void;
    readonly writeFail: (title: string) => void;
    readonly writeSkip: (title: string, reason: string) => void;
    /** Surfaces a present-but-broken library before degrading — see {@link OptionalLibraryImporter}. */
    readonly writeWarning: (text: string) => void;
};

/**
 * Multi-step orchestration behind `io.tasks()`: `listr2` when the
 * terminal can render it, and a sequential fallback loop when it is
 * unavailable (externalised production bundle) or the run is silent.
 * The first failing step's error is rethrown in every mode.
 */
export class TaskList
{
    public static readonly displayName: string = "TaskList";

    public static async run(
        tasks: readonly ConsoleTask[],
        renderMode: TaskListRenderMode,
        fallbackWriters: TaskListFallbackWriters,
        // The literal specifier stays here so the bundler's static
        // analysis (and --external marking) sees it; tests inject a
        // failing importer through this seam.
        importLibrary: () => Promise<typeof import("listr2")> = () => import("listr2")
    ): Promise<void>
    {
        const usesListrRenderer = renderMode === TaskListRenderMode.Decorated
            || renderMode === TaskListRenderMode.Simple;

        if (usesListrRenderer)
        {
            const ranViaListr = await TaskList.tryRunViaListr(
                tasks,
                renderMode,
                importLibrary,
                fallbackWriters.writeWarning
            );

            if (ranViaListr)
            {
                return;
            }
        }

        await TaskList.runSequentially(tasks, fallbackWriters);
    }

    /**
     * Returns `false` only when the library itself cannot be loaded —
     * a task failure inside a successfully-created runner is a real
     * error and propagates to the caller unchanged.
     */
    private static async tryRunViaListr(
        tasks: readonly ConsoleTask[],
        renderMode: TaskListRenderMode,
        importLibrary: () => Promise<typeof import("listr2")>,
        writeWarning: (text: string) => void
    ): Promise<boolean>
    {
        const listrModule = await OptionalLibraryImporter.import("listr2", importLibrary, writeWarning);

        if (listrModule === null)
        {
            return false;
        }

        const runner = new listrModule.Listr(
            tasks.map((consoleTask) => ({
                title: consoleTask.title,
                task: async () => consoleTask.task(),
                ...(consoleTask.skip === undefined ? {} : { skip: consoleTask.skip }),
            })),
            {
                renderer: renderMode === TaskListRenderMode.Decorated ? "default" : "simple",
                exitOnError: true,
            }
        );

        await runner.run();

        return true;
    }

    private static async runSequentially(
        tasks: readonly ConsoleTask[],
        fallbackWriters: TaskListFallbackWriters
    ): Promise<void>
    {
        for (const consoleTask of tasks)
        {
            const skipReason = consoleTask.skip?.();

            if (typeof skipReason === "string")
            {
                fallbackWriters.writeSkip(consoleTask.title, skipReason);
                continue;
            }

            fallbackWriters.writeStep(`${consoleTask.title}...`);

            try
            {
                await consoleTask.task();
            }
            catch (taskError)
            {
                fallbackWriters.writeFail(consoleTask.title);
                throw taskError;
            }

            fallbackWriters.writeSucceed(consoleTask.title);
        }
    }
}
