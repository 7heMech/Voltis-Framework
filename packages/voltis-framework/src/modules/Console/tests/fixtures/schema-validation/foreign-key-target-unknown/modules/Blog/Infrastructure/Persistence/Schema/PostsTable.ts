import { idPrimaryKey, integer, table, text } from "@voltis/modules/Database/main";

// An inline, unexported target: no scanned file exports a table named
// `authors`, so the reference cannot be resolved by identity or name.
const authors = table("authors", {
    id: idPrimaryKey(),
    name: text(),
});

export const posts = table("posts", {
    id: idPrimaryKey(),
    authorId: integer("author_id").references(() => authors.id),
    title: text(),
});
