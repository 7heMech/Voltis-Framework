/**
 * Whether a request asked for the stored session it loaded to be
 * deleted at its save, and on what condition:
 *
 * - `not-requested`: it did not.
 * - `unconditional`: the row is deleted by its id, whatever ID it holds
 *   by then. This is a sign-out, which ends the session even when
 *   another request gave it a new ID meanwhile.
 * - `unless-replaced-or-locked`: the row is deleted only while it still
 *   holds the ID the request loaded it by, and no other request holds
 *   its lock. This is a framework module ending a session over what the
 *   request read with it, which another request of the same session may
 *   be changing at that moment.
 */
export type SessionInvalidationRequest = "not-requested" | "unconditional" | "unless-replaced-or-locked";
