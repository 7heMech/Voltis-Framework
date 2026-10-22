import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

export const notes = table("notes", { id: idPrimaryKey(), body: text() });
