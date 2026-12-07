/**
 * What the admin's "create a user" form sends: the fields
 * CreateUserRequest validates, as they travel in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type CreateUserInput = {
    readonly email: string;
    readonly firstName: string;
    readonly lastName: string;
};
