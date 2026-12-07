/** What `context.auth.authenticate()` takes: the address and the password a visitor typed. */
export type SignInCredentials = {
    readonly email: string;
    readonly password: string;
};
