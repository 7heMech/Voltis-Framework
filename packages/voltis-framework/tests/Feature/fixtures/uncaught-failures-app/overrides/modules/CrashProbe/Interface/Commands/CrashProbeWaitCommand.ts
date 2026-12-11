// Composed over `minimal-app` as `modules/CrashProbe/Interface/Commands/CrashProbeWaitCommand.ts`.
import { Command, defineSignature } from "#voltis/modules/Console/main";

/**
 * A long-running command, as `queue:work` is: it takes the application's
 * termination requests and runs until one arrives. Once it is waiting, a
 * timer throws, and the request that failure produces ends the wait. The
 * command then returns success, and the process must still exit with code
 * 1, which is what the suite asserts.
 */
export class CrashProbeWaitCommand extends Command
{
    public static readonly signature = defineSignature("crash-probe:wait");

    public static readonly description = "Wait for a termination request, while a timer throws.";

    // It runs for as long as the process does, as a long-running command does.
    public static override readonly runsInRequestScope: boolean = false;

    public async handle(): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail("crash-probe:wait needs a booted application.");
        }

        const terminationRequested = Promise.withResolvers<void>();

        application.onTerminationRequest((request) =>
        {
            process.stdout.write(`FIXTURE_TERMINATION_REQUEST:${request.cause}\n`);
            terminationRequested.resolve();
        });

        setTimeout(() =>
        {
            throw new Error("crash probe: thrown while a long-running command waits");
        }, 50);

        process.stdout.write("FIXTURE_COMMAND_WAITING\n");
        await terminationRequested.promise;

        return Command.SUCCESS;
    }
}
