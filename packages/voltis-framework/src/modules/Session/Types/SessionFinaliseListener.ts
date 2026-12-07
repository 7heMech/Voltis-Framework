import type { SessionFinaliseReport } from "@voltis/modules/Session/Types/SessionFinaliseReport";

/**
 * What another framework module registers with `SessionLifecycle` to be
 * told, once per request, how the request's session was saved. It is
 * awaited before the response is sent.
 */
export type SessionFinaliseListener = (report: SessionFinaliseReport) => void | Promise<void>;
