import type { ProcessorContract } from "@voltis/modules/Logging/Contracts/ProcessorContract";
import { RequestLogFrame } from "@voltis/modules/Logging/Internal/RequestLogFrame";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/**
 * Adds the id of the request, or the job attempt, to every record
 * logged while it runs, as `extra.requestId`. The id is read from the
 * logger's request frame, which the HTTP kernel enters around every
 * request and the job kernel around every attempt at a job, so any log
 * call made anywhere downstream, across awaits, timers and microtasks,
 * picks it up.
 *
 * Userland code may also call {@link runWithRequestId} directly to share an
 * id across out-of-band async work (queue jobs, scheduled tasks).
 */
export class RequestIdProcessor implements ProcessorContract
{
    public process(record: LogRecord): LogRecord
    {
        const requestId = RequestLogFrame.currentRequestId();

        if (requestId !== null)
        {
            record.extra.requestId = requestId;
        }

        return record;
    }

    public runWithRequestId<CallbackReturn>(requestId: string, callback: () => CallbackReturn): CallbackReturn
    {
        return RequestLogFrame.run(requestId, callback);
    }

    public currentRequestId(): string | null
    {
        return RequestLogFrame.currentRequestId();
    }
}
