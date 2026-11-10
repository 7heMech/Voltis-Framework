import type { Input } from "@voltis/modules/Console/Input/Input";
import { DetachedQueueStopper } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { QueueStopReportRenderer } from "@voltis/modules/Console/QueueControl/QueueStopReportRenderer";
import { DetachedControlCommand } from "@voltis/modules/Console/ServerControl/DetachedControlCommand";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * Implements `voltis queue:stop`: SIGTERM to the supervisor `queue:start`
 * started, which drains its workers, so each running job may finish; a
 * wait of up to the supervisor's own recorded stop budget (`--timeout`
 * overrides it); SIGKILL only when its pid's identity is corroborated;
 * then any worker that outlived its supervisor, all at once; then the
 * instance files.
 *
 * Bootless tier by necessity: stopping must work even when the app's
 * current code would not boot. Idempotent — stopping workers that are not
 * running is a success, because the goal state is already true.
 */
export class QueueStopCommand extends DetachedControlCommand
{
    public static override readonly displayName: string = "QueueStopCommand";

    public static readonly signature = defineSignature("queue:stop")
        .option("timeout", {
            description: "Maximum milliseconds to wait for the supervisor to stop its workers before escalating to SIGKILL.",
        });

    public static readonly description = "Stop the queue workers 'queue:start' started, letting their running jobs finish.";

    public static override readonly runsInRequestScope: boolean = false;

    public async handle(input: Input<typeof QueueStopCommand.signature>): Promise<number>
    {
        await this.assertVoltisAppRoot();

        const timeoutOverrideMs = this.parseTimeoutOption(input.option("timeout"));
        const stopReport = await new DetachedQueueStopper({ basePath: this.context.basePath }).stop({
            ...(timeoutOverrideMs !== undefined ? { timeoutOverrideMs: timeoutOverrideMs } : {}),
        });

        return new QueueStopReportRenderer(this.io).render(stopReport);
    }
}
