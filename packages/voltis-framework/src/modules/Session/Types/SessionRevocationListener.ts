import type { SessionRevocationScope } from "@voltis/modules/Session/Types/SessionRevocationScope";

/**
 * What another framework module registers with the session module's
 * revocation reporter to be told which sessions a revocation covered,
 * once its statement has run. It is awaited before the revocation's
 * event is dispatched.
 */
export type SessionRevocationListener = (scope: SessionRevocationScope) => void | Promise<void>;
