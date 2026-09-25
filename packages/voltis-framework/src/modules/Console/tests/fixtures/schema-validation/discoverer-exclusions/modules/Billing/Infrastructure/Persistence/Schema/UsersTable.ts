import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// The one real declaration. The excluded files under `tests/`, `dist/`
// and `build/` each declare a `users` twin, so a leaked directory
// exclusion surfaces as a duplicate table rather than passing
// silently; the `.d.ts` beside it evaluates to an empty module, so its
// leak shows only in the discovered-file list and the file count,
// never as a duplicate.
export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
});
