import { Resource } from 'voltis/http';

import type { DemoUserRepository } from '@modules/DatabaseDemo/Infrastructure/Persistence/DemoUserRepository';
import { DemoTeamResource } from '@modules/DatabaseDemo/Interface/Resources/DemoTeamResource';

/** A user with their team loaded — the shape DemoUserRepository.findMembers() hands back. */
type DemoMember = Awaited<ReturnType<DemoUserRepository['findMembers']>>[number];

// Typed to the loaded shape: shaping a user read without with(team) is a
// compile error here, rather than a response missing its team. make()
// passes null through, so a user without a team carries `team: null`.
export class DemoMemberResource extends Resource<DemoMember>
{
    public static readonly displayName: string = 'DemoMemberResource';

    public toJson(member: DemoMember)
    {
        return {
            id: member.id,
            email: member.email,
            plan: member.plan,
            team: DemoTeamResource.make(member.team),
        };
    }
}
