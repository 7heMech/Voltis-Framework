import { Resource } from 'voltis/http';
import type { InferRow } from 'voltis/database';
import type { demoTeams } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoTeamsTable';

/** A demo teams row, as the query builder and a loaded relation hand it back. */
type DemoTeamRow = InferRow<typeof demoTeams>;

// A team as it appears inside another response — nested by
// DemoMemberResource with DemoTeamResource.make(member.team).
export class DemoTeamResource extends Resource<DemoTeamRow>
{
    public static readonly displayName: string = 'DemoTeamResource';

    public toJson(team: DemoTeamRow)
    {
        return {
            id: team.id,
            name: team.name,
        };
    }
}
