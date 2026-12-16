import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// A look-alike: `Distribution/` starts with `dist` but is not the
// `dist` segment — kept, as a nested directory.
export const lists = table("lists", {
    id: idPrimaryKey(),
    title: text(),
});
