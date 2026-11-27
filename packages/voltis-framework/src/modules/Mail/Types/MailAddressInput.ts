/**
 * An address as application code gives it: the address alone, or with the
 * name to show beside it.
 */
export type MailAddressInput = string | {
    readonly address: string;
    readonly name?: string | null;
};
