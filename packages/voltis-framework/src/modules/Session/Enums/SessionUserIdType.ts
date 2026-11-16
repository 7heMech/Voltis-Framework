/**
 * The type of the `user_id` column a session row holds, which is the type
 * of the users table's key. It is fixed once the table is installed.
 */
export const SessionUserIdType = {
    Bigint: "bigint",
    Uuid: "uuid",
} as const;

export type SessionUserIdType = typeof SessionUserIdType[keyof typeof SessionUserIdType];
