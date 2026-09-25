import { table, text } from "@voltis/modules/Database/main";

// Two properties mapped to one column name: the declaration check
// throws a `SchemaDefinitionError` that names the table, and the file
// never finishes importing.
export const broken = table("broken", {
    a: text("dup"),
    b: text("dup"),
});
