/**
 * What the "email me a sign-in link" form sends: the field
 * SendSignInLinkRequest validates, as it travels in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type SendSignInLinkInput = {
    readonly email: string;
};
