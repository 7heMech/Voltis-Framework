/**
 * What a driver reports once it has handed a mail over: who it was
 * accepted for, who was refused, and the id the mail server or mail API
 * gave it, when it gives one.
 */
export type DriverReceipt = {
    readonly accepted: readonly string[];
    readonly rejected: readonly string[];
    readonly providerMessageId: string | null;
};
