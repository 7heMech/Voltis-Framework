// Composed over `live-app` as `modules/Registration/Interface/Commands/RegisterMemberCommand.ts`.
import { Command, CommandValidation, defineSignature, Input } from "#voltis/modules/Console/main";
import { db } from "#voltis/modules/Database/main";
import { v } from "#voltis/modules/Validation/main";
import { members } from "../../Infrastructure/Persistence/Schema/MembersTable";
import { teams } from "../../Infrastructure/Persistence/Schema/TeamsTable";

// Declared before the command so the command's static initialiser can
// reference it by identity. The argv strings are coerced per field, so
// `team` reaches its number rules as a number.
export class RegisterMemberValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().required().bail().email().unique(members.email),
            team: v.number().required().bail().integer().exists(teams.id),
        });
    }
}

// The console half of the validation channel cases. The declared
// `static validation` runs BEFORE handle(), so a payload a database
// rule refuses settles with exit code 2 and never reaches the insert
// or the marker line below.
export class RegisterMemberCommand extends Command
{
    public static readonly signature = defineSignature("member:register")
        .argument("email", { description: "The new member's email address" })
        .argument("team", { description: "The id of the team the member joins" });

    public static readonly description = "Register a member through the declared database validation.";

    public static override readonly validation = RegisterMemberValidation;

    public async handle(input: Input<typeof RegisterMemberCommand.signature>): Promise<number>
    {
        const registration = await input.validate(RegisterMemberValidation);

        await db().insert(members).values({ email: registration.email, teamId: registration.team }).execute();

        this.io.line(`MEMBER_REGISTERED:${registration.email}`);

        return Command.SUCCESS;
    }
}
