import type { Duration } from "@voltis/modules/DateTime/Duration";

/** What `context.auth.impersonate()` takes beside the user. Each defaults to its setting in `config/auth.ts`. */
export type ImpersonateOptions = {
    /**
     * `true` refuses every request that would change something while
     * it lasts, unless its route carries
     * `AllowWhileImpersonatingMiddleware`. Defaults to
     * `auth.impersonation.readOnly`.
     */
    readonly readOnly?: boolean;

    /** How long it may last before it ends by itself. Defaults to `auth.impersonation.maxDuration`. */
    readonly maxDuration?: Duration;

    /**
     * Why it is being done, for the record: carried on
     * `ImpersonationStartedEvent` and written to the log. It is not
     * kept in the session.
     */
    readonly reason?: string;
};
