/**
 * What a user is typed as until the app has added its users table to
 * `AuthTypes`. Its one property is named for what to add, so reading a
 * column off `context.user` fails to compile with a message that names
 * this type, and the type says what is missing.
 */
export interface UsersTableNotDeclared
{
    readonly "Add `declare module 'voltis/auth' { interface AuthTypes { users: typeof users } }` beside your users table": never;
}
