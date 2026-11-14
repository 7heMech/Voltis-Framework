import { Job } from "@voltis/modules/Application/Job";
import { SlotSealedError } from "@voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { RequestScopedServiceSlot } from "@voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import { Hash } from "@voltis/modules/Hashing/Hash";
import { Queue } from "@voltis/modules/Queue/Queue";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** What one attempt to change a global slot from inside a running job came to. */
type SlotWriteAttempt = Readonly<Record<string, unknown>>;

/**
 * Tries to change three global slots while it runs on a worker, and notes
 * what each attempt came to: the `Queue` and `Hash` facades' singleton
 * slots, rebound to the service each already holds, and a request-scoped
 * slot of its own, reset. Each write is harmless if it goes through, so a
 * worker that fails to seal its slots still finishes the job, and the
 * note says the write was allowed.
 */
export class CmdRebindFacadeJob extends Job<ProbeJobPayload>
{
    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            job: "CmdRebindFacadeJob",
            sealed: GlobalServiceSlot.areBindsSealed(),
            writes: [
                CmdRebindFacadeJob.attemptWrite("Queue.bind", CmdRebindFacadeJob.rebindQueueFacade),
                CmdRebindFacadeJob.attemptWrite("Hash.bind", CmdRebindFacadeJob.rebindHashFacade),
                CmdRebindFacadeJob.attemptWrite("request-scoped reset", CmdRebindFacadeJob.resetRequestScopedSlot),
            ],
        });
    }

    private static rebindQueueFacade(): void
    {
        Queue.bind(Queue.current());
    }

    private static rebindHashFacade(): void
    {
        Hash.bind(Hash.current());
    }

    private static resetRequestScopedSlot(): void
    {
        RequestScopedServiceSlot.forFacade<object>({
            facadeName: "CmdVisit",
            module: "Probe",
            lifetime: Lifetime.REQUEST_SCOPED,
        }).reset();
    }

    private static attemptWrite(label: string, writeSlot: () => void): SlotWriteAttempt
    {
        try
        {
            writeSlot();

            return { label: label, outcome: "allowed" };
        }
        catch (writeError)
        {
            if (writeError instanceof SlotSealedError)
            {
                return {
                    label: label,
                    outcome: "refused",
                    error: writeError.name,
                    attemptedAction: writeError.attemptedAction,
                    slotKind: writeError.slotKind,
                    serviceLabel: writeError.serviceLabel,
                };
            }

            return { label: label, outcome: "failed otherwise", error: String(writeError) };
        }
    }
}
