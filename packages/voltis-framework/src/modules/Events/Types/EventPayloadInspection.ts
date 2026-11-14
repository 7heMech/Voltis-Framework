/**
 * What `EventPayloadGuard` found when it walked one event:
 *
 * - `clean`: no object the ORM handed out, anywhere in the event.
 * - `request-owned`: one, at `fieldPath`, such as `user` or
 *   `lines[2].product`, the first in the order the event's fields are
 *   declared.
 * - `limit-reached`: none in the first `visitedObjectCount` objects, where
 *   the walk stopped with more still to look at, so the rest of the event
 *   was not checked.
 */
export type EventPayloadInspection =
    | { readonly outcome: "clean" }
    | { readonly outcome: "request-owned"; readonly fieldPath: string }
    | { readonly outcome: "limit-reached"; readonly visitedObjectCount: number };
