import { enumType, idPrimaryKey, table } from "@voltis/modules/Database/main";

// The empty value list is refused by `enumType()` itself, while the
// column object is still being built — before `table()` runs — so the
// error carries no table name.
export const bareEnum = table("bare_enum", {
    id: idPrimaryKey(),
    plan: enumType("plan", []),
});
