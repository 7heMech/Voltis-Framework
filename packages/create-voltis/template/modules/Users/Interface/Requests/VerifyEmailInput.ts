/**
 * What the verify page sends with a typed code: the field
 * VerifyEmailRequest validates, as it travels in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type VerifyEmailInput = {
    readonly code: string;
};
