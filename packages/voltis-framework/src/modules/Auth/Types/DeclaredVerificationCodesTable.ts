import type { VerificationCodesTable } from "@voltis/modules/Auth/Codes/VerificationCodesTable";

/** The verification codes table as `VerificationCodesTable.declare()` declares it. */
export type DeclaredVerificationCodesTable = ReturnType<typeof VerificationCodesTable.declare>;
