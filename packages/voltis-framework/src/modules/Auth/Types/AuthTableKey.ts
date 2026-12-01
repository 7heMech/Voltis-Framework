/**
 * One of the tables `auth:install-tables` creates: the app's users
 * table, and the three tables the Auth module keeps its links and codes
 * in.
 */
export type AuthTableKey = "users" | "resetTokens" | "magicLinks" | "verificationCodes";
