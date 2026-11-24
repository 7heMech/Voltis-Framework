import { AsyncLocalStorage } from "node:async_hooks";

import type { ProcessorContract } from "@voltis/modules/Logging/Contracts/ProcessorContract";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

type RequestStoreFrame = {
    readonly requestId: string;
};

/**
 * Carries a per-request id through async work using
 * `AsyncLocalStorage<RequestStoreFrame>`. The HTTP kernel enters a new
 * frame around every request that has an id, and the job kernel around
 * every attempt at a job, and any log call made anywhere downstream — across
 * awaits, `setTimeout`, microtasks — automatically picks the id up via this
 * processor.
 *
 * Userland code may also call {@link runWithRequestId} directly to share an
 * id across out-of-band async work (queue jobs, scheduled tasks).
 */
export class RequestIdProcessor implements ProcessorContract
{
    private readonly storage: AsyncLocalStorage<RequestStoreFrame>;

    public constructor()
    {
        this.storage = new AsyncLocalStorage<RequestStoreFrame>();
    }

    public process(record: LogRecord): LogRecord
    {
        const currentFrame = this.storage.getStore();

        if (currentFrame !== undefined)
        {
            record.extra.requestId = currentFrame.requestId;
        }

        return record;
    }

    public runWithRequestId<CallbackReturn>(requestId: string, callback: () => CallbackReturn): CallbackReturn
    {
        return this.storage.run({ requestId: requestId }, callback);
    }

    public currentRequestId(): string | null
    {
        const currentFrame = this.storage.getStore();
        return currentFrame !== undefined ? currentFrame.requestId : null;
    }
}
