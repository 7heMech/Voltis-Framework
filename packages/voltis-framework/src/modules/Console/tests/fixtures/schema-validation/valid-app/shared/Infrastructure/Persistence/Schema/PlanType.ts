import { enumType } from "@voltis/modules/Database/main";

// One enum declaration with two registration sites: this standalone
// export, and the `users.plan` column that imports it.
export const planType = enumType("plan", ["free", "pro"]);
