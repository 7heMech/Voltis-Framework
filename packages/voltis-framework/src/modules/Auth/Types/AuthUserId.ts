import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * The type of a user's id: the type of the `id` column of the app's
 * users table, a number for a bigint key and text for a uuid key. Until
 * the app has declared its table, either.
 */
export type AuthUserId = AuthUser extends { readonly id: infer IdType extends SessionUserId } ? IdType : SessionUserId;
