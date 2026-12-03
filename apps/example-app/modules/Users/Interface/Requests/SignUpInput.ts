/**
 * What a request to sign up sends: the fields SignUpRequest validates,
 * as they travel in JSON.
 *
 * A page builds a value of this type, and SignUpRequest.ts checks at
 * compile time that its fields are the fields the request's schema
 * validates. The browser's code imports this file, so it imports
 * nothing the server runs on.
 */
export type SignUpInput = {
    readonly email: string;
    readonly password: string;

    /** The password typed a second time. The server checks that the two match. */
    readonly passwordConfirmation: string;

    readonly firstName: string;
    readonly lastName: string;
};
