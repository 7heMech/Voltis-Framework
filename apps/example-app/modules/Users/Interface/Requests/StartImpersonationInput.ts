/**
 * What the admin's "sign in as this user" form sends: the fields
 * StartImpersonationRequest validates, as they travel in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type StartImpersonationInput = {
    readonly userId: number;
    readonly reason: string;
};
