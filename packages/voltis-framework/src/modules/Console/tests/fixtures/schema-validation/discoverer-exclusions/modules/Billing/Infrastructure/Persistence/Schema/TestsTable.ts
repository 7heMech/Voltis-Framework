import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// A look-alike: `tests` is a substring of the file name, not a
// directory segment, so the exclusion does not apply and the file is
// kept.
export const tests = table("tests", {
    id: idPrimaryKey(),
    name: text(),
});
