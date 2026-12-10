/**
 * Which transports a record waiting in the logger's queue is handed to:
 *
 * - `EveryTransport`: every transport that takes its level, as the record
 *   of an ordinary log call is.
 * - `TransportsLeftUnwritten`: only the transports that answered
 *   `NotWritten` when the record was written immediately. Every other
 *   transport has already been asked, so handing it the record again would
 *   write it twice.
 */
export const QueuedRecordDelivery = {
    EveryTransport: "every-transport",
    TransportsLeftUnwritten: "transports-left-unwritten",
} as const;

export type QueuedRecordDelivery = typeof QueuedRecordDelivery[keyof typeof QueuedRecordDelivery];
