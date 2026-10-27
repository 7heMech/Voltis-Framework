/**
 * Why a request-owned object refused a read or a write: the calling
 * code runs in another request's scope, or in work another request
 * stepped out of its scope to run (`other-request`); it runs outside
 * any request — boot, or a timer or listener no request started
 * (`outside-request`); or the request that owns the object has ended
 * (`request-ended`).
 */
export type RequestOwnedObjectReason = "other-request" | "outside-request" | "request-ended";
