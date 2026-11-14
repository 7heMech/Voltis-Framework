/** Which failed jobs a retry is over: every one, the ones with these ids, or the ones of these classes. */
export type FailedJobSelection =
    | { readonly by: "all" }
    | { readonly by: "id"; readonly ids: readonly string[] }
    | { readonly by: "class-key"; readonly jobClassKeys: readonly string[] };
