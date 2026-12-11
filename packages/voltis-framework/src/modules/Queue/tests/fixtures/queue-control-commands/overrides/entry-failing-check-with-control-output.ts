// Composed over `queue-live-app` as `entry-failing-check-with-control-output.ts`.
// An entry whose `queue:work --check` fails at once, having written two
// lines that carry raw control characters (an OSC that would retitle the
// terminal's window, an erase-line sequence, a cursor-up sequence and a
// backspace) to its output, which the queue's capture log receives: what
// a restart shows of a check's output must reach the terminal without
// them. Run with anything else, it is the fixture's own entry.
import { Application } from "#voltis/modules/System/Application";

if (process.argv.includes("--check"))
{
    process.stdout.write(
        "\u001B]0;retitled\u0007The check failed\u001B[2K on purpose.\n" +
        "\u001B[1AA second line\u0008.\n"
    );
    process.exitCode = 1;
}
else
{
    process.exit(await new Application({ basePath: import.meta.dir }).runFromCommandLine());
}
