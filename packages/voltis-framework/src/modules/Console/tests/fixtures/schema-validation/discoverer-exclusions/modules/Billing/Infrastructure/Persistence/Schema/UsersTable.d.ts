// A declaration file beside its source: excluded by extension. A leak
// would register nothing — the runtime evaluates a `.d.ts` to an empty
// module, so no second `users` ever reaches the registry — and would
// surface only through the discoverer's pin of the discovered list
// (and the command's file count), never as a duplicate table.
export declare const users: { readonly $name: "users" };
