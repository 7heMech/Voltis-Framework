/**
 * What an app tells the Auth module's types about itself. It is empty
 * here, and the app adds its users table to it, once, beside the
 * table's declaration:
 *
 * ```ts
 * declare module 'voltis/auth'
 * {
 *     interface AuthTypes
 *     {
 *         users: typeof users;
 *     }
 * }
 * ```
 *
 * From that one line `context.user`, `Auth.createUser()`'s input and
 * every user the framework hands back are typed to the app's own table.
 * An interface, and not a type alias, because only an interface can be
 * added to from another file.
 */
export interface AuthTypes {}
