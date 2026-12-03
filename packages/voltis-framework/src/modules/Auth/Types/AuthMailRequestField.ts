/**
 * A field of a queued auth email's payload that `AuthMailRequestError`
 * can name: the payload as a whole, the two fields every email's
 * request has, and the three more that the notice of a changed address
 * carries.
 */
export type AuthMailRequestField = "payload" | "kind" | "userId" | "previousEmail" | "newEmail" | "changedAtMs";
