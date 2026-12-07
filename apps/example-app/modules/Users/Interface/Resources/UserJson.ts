/**
 * A user as the app sends one to a page: what UserResource builds. The
 * browser's code imports this file, so it imports nothing the server
 * runs on.
 */
export type UserJson = {
    readonly id: number;
    readonly email: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly isEmailVerified: boolean;

    /** Whether the user is one of the app's admins, so a page can show them the admin's links. */
    readonly isAdmin: boolean;
};
