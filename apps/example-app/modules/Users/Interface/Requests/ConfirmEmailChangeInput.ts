/**
 * What the profile page sends with the code for a new address: the
 * field ConfirmEmailChangeRequest validates, as it travels in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type ConfirmEmailChangeInput = {
    readonly code: string;
};
