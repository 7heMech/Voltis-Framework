/**
 * What a request to sign in sends: the fields SignInRequest validates,
 * as they travel in JSON. The browser's code imports this file, so it
 * imports nothing the server runs on.
 */
export type SignInInput = {
    readonly email: string;
    readonly password: string;
};
