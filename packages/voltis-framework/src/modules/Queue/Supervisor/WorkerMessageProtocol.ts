import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";
import type { WorkerMessage, WorkerReadyMessage } from "@voltis/modules/Queue/Supervisor/Types/WorkerMessage";

/**
 * The messages a worker sends its supervisor over the IPC channel, built
 * on one side and judged on the other. A message arrives from another
 * process, so the supervisor acts only on what {@link read} rebuilt from
 * it, field by field.
 */
export class WorkerMessageProtocol
{
    public static readonly displayName: string = "WorkerMessageProtocol";

    public static ready(stopBudgetMs: number): WorkerReadyMessage
    {
        return { type: "ready", stopBudgetMs: stopBudgetMs };
    }

    /** The message, rebuilt, or `null` when it is not one a worker sends. */
    public static read(candidate: unknown): WorkerMessage | null
    {
        if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate))
        {
            return null;
        }

        const record = candidate as Record<string, unknown>;

        if (record["type"] === "ready" && WorkerStopBudget.isWithinDomain(record["stopBudgetMs"]))
        {
            return WorkerMessageProtocol.ready(record["stopBudgetMs"]);
        }

        return null;
    }
}
