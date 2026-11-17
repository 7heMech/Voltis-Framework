/**
 * What an extension says about an object the walk met, every answer
 * named:
 *
 * - `unclaimed`: the object is not one of the extension's, so the walk
 *   carries on with its own rules.
 * - `refused`: the object must not travel. `reason` is a short stable
 *   name for why, and `description` finishes the sentence "it is…" in a
 *   refusal's message.
 * - `tagged`: the object travels as text under the extension's tag, and
 *   the extension rebuilds it from that text on the way back.
 */
export type PlainDataClaim =
    | { readonly outcome: "unclaimed" }
    | { readonly outcome: "refused"; readonly reason: string; readonly description: string }
    | { readonly outcome: "tagged"; readonly tag: string; readonly text: string };
