/**
 * What the "change my email address" form sends: the fields
 * ChangeEmailRequest validates, as they travel in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type ChangeEmailInput = {
    readonly email: string;
    readonly currentPassword: string;
};
