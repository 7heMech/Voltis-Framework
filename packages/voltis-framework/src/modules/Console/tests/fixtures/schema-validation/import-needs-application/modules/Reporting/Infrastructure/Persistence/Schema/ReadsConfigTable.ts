import { config } from "#voltis/modules/Config/main";
import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// A module-scope `config()` read: the declaration names its connection
// from the config tree while being imported, which a bootless run has
// no tree to answer.
const defaultConnection = config<string>("database.default", "postgres");

export const reports = table("reports", {
    id: idPrimaryKey(),
    title: text(),
}, { connection: defaultConnection });
