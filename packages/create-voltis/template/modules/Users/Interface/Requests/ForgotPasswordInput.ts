/**
 * What the "forgot my password" form sends: the fields
 * ForgotPasswordRequest validates, as they travel in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type ForgotPasswordInput = {
    readonly email: string;
};
