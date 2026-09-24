import { bigint, idPrimaryKey, table } from "@voltis/modules/Database/main";

// `legacyId` is a number like the key, but it is neither the primary
// key nor unique, so nothing may reference it.
export const teams = table("teams", {
    id: idPrimaryKey(),
    legacyId: bigint().asNumber(),
});
