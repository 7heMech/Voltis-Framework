/**
 * One value's honest domain: what it must be, in words, and the check for it.
 */
export type QueueValueRule = {
    readonly requirement: string;
    readonly accepts: (value: unknown) => boolean;
};
