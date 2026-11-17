/**
 * What became of an ID a request presented: its hash, or that it does not
 * have the shape of an ID the server issues, so no session could hold it.
 */
export type SessionTokenHashing =
    | { readonly outcome: "hashed"; readonly hash: string }
    | { readonly outcome: "malformed" };
