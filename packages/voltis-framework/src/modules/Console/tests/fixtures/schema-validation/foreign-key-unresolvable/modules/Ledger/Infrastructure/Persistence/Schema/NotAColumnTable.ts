import { foreignId, idPrimaryKey, table } from "#voltis/modules/Database/main";

// The thunk returns a string where a column reference belongs; the
// cast forces past the type that would otherwise refuse it, so the
// runtime shape check is what reports it.
export const notAColumn = table("not_a_column", {
    id: idPrimaryKey(),
    teamId: foreignId(() => "teams.id" as never),
});
