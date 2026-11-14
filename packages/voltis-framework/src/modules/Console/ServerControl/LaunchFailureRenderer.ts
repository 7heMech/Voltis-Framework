import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

/**
 * The parts of a failed detached start that `server:start` and
 * `queue:start` render alike: a missing entry file, and the child's
 * captured output. Error lines go through `io.error`, which always emits
 * (even under `--quiet`), so a failed start is never quiet.
 */
export class LaunchFailureRenderer
{
    public static readonly displayName: string = "LaunchFailureRenderer";

    public constructor(private readonly io: ConsoleIo) {}

    /** `distRequested` says whether `--dist` chose the entry, which adds the build hint. */
    public renderEntryMissing(attemptedPath: string, distRequested: boolean): number
    {
        if (distRequested)
        {
            this.io.error(`The compiled bundle was not found at '${this.io.sanitise(attemptedPath)}'.`);
            this.io.commandHint("bun voltis build", { lead: "Build it first with" });

            return ExitCode.Failure;
        }

        this.io.error(`Entry file not found at '${this.io.sanitise(attemptedPath)}'.`);

        return ExitCode.Failure;
    }

    public renderCaptureTail(captureTail: string, capturePath: string): void
    {
        if (captureTail !== "")
        {
            this.io.error("Child output:");

            // Sanitised per line: `sanitise` strips control characters
            // (including newlines), so a whole-tail pass would flatten
            // the child's output into one unreadable line.
            for (const captureLine of captureTail.split("\n"))
            {
                this.io.error(this.io.sanitise(captureLine));
            }
        }

        this.io.comment(`Full output: ${this.io.sanitise(capturePath)}`);
    }
}
