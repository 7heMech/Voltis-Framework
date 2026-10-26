/**
 * Why a request-owned object refused a read or a write: the calling
 * code runs in another request's scope, or the request that owns the
 * object has ended.
 */
export type RequestOwnedObjectReason = "other-request" | "request-ended";
