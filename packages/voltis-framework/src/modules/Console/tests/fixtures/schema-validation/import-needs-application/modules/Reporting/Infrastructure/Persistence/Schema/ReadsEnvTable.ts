import { env } from "@voltis/modules/Config/main";
import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// A module-scope `env()` read, outside the config-loading phase that
// is the only place `env()` is answered.
export const reportingDatabaseUrl = env<string>("DB_URL");

export const snapshots = table("snapshots", {
    id: idPrimaryKey(),
    label: text(),
});
