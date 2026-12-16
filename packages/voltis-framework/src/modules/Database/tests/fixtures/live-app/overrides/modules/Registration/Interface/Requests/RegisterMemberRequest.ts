// Composed over `live-app` as `modules/Registration/Interface/Requests/RegisterMemberRequest.ts`.
import { RequestValidation, v } from "#voltis/modules/Validation/main";
import { members } from "../../Infrastructure/Persistence/Schema/MembersTable";
import { teams } from "../../Infrastructure/Persistence/Schema/TeamsTable";

// The form request the served validation case posts to. Each database
// rule sits last behind `.bail()`, the documented shape: a value an
// earlier rule refuses never costs a query.
export class RegisterMemberRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().required().bail().email().unique(members.email),
            teamId: v.number().required().bail().integer().exists(teams.id),
        });
    }
}
