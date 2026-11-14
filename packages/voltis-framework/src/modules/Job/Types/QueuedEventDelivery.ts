/**
 * A queued listener's stored event, decoded: the class key it was
 * queued under, and its own fields, temporal values rebuilt.
 */
export type QueuedEventDelivery = {
    readonly eventClassKey: string;
    readonly fields: Readonly<Record<string, unknown>>;
};
