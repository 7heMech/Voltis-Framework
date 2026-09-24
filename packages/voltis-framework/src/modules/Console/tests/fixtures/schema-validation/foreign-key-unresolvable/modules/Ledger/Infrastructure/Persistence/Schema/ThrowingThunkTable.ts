import { idPrimaryKey, integer, table } from "@voltis/modules/Database/main";

// The thunk is stored uncalled at declaration and only runs when the
// validator resolves the target — which is where this one throws.
export const throwingThunk = table("throwing_thunk", {
    id: idPrimaryKey(),
    userId: integer("user_id").references(() => {
        throw new Error("target not built yet");
    }),
});
