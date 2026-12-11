import { table, text } from "#voltis/modules/Database/main";

// A loader finding: the import throws before the module finishes.
export const broken = table("broken", {
    a: text("dup"),
    b: text("dup"),
});
