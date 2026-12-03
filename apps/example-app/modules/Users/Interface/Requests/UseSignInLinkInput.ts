/**
 * What the page a magic sign-in link opens sends: the field
 * UseSignInLinkRequest validates, as it travels in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type UseSignInLinkInput = {
    readonly token: string;
};
