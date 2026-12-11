import type { TransportContract } from "#voltis/modules/Logging/Contracts/TransportContract";
import type { QueuedRecordDelivery } from "#voltis/modules/Logging/Enums/QueuedRecordDelivery";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";

/**
 * A record waiting in the logger's queue, with which transports it is for.
 *
 * A record written immediately is queued only for the transports that
 * answered `NotWritten`. It carries whether another transport wrote it
 * then, so a later failure of those transports is never reported as the
 * record having been lost when it was not, and whether the logger wrote
 * it to stderr then, so that failure does not write it there a second
 * time.
 */
export type QueuedLogRecord =
    | {
        readonly delivery: typeof QueuedRecordDelivery.EveryTransport;
        readonly record: LogRecord;
    }
    | {
        readonly delivery: typeof QueuedRecordDelivery.TransportsLeftUnwritten;
        readonly record: LogRecord;
        readonly transports: readonly TransportContract[];
        readonly wasWrittenImmediately: boolean;
        readonly wasWrittenToStderr: boolean;
    };
