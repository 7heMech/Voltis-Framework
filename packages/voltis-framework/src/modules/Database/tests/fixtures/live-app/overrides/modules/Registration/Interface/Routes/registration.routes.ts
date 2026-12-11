// Composed over `live-app` as `modules/Registration/Interface/Routes/registration.routes.ts`.
import { HttpStatus } from "#voltis/modules/Http/main";
import { db } from "#voltis/modules/Database/main";
import type { Router } from "#voltis/modules/Http/main";
import { RegisterMemberRequest } from "../Requests/RegisterMemberRequest";
import { members } from "../../Infrastructure/Persistence/Schema/MembersTable";

// The HTTP half of the validation channel cases. A payload the form
// request refuses never reaches the insert: the ValidationException it
// throws is the framework's own 422, with no handler written here.
export function registerRegistrationRoutes(router: Router): void
{
    router.post("/registration/members", async (context) => {
        const registration = await context.request.validate(RegisterMemberRequest);

        await db().insert(members).values({ email: registration.email, teamId: registration.teamId }).execute();

        return context.response.json({ registered: registration.email }, HttpStatus.CREATED);
    });
}
