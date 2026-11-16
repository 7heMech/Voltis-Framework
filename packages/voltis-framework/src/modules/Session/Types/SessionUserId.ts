/**
 * The id of the user a session belongs to: a number when
 * `session.userIdType` is `bigint`, a uuid string when it is `uuid`.
 */
export type SessionUserId = number | string;
