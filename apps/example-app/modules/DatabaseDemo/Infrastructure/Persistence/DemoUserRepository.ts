import { belongsTo, relations } from 'voltis/database';

import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { demoTeams } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoTeamsTable';
import { demoUsers } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoUsersTable';

/**
 * The demo users' repository — tier 1: it hands back the rows
 * themselves, as tracked objects, so a row is changed and staged as the
 * same object, and the next commit writes it. Each user's team is a
 * relation, loaded by `with()` and filtered on by `whereHas()`.
 */
export class DemoUserRepository extends TableRepository<typeof demoUsers>
{
    public static override readonly displayName: string = 'DemoUserRepository';

    protected readonly table = demoUsers;

    public readonly relations = relations(demoUsers, {
        team: belongsTo(demoTeams, demoUsers.teamId),
    });

    /**
     * Every user with their team, the members listing's named load: one
     * query for the users and one for all their teams. Its return type
     * names the loaded shape DemoMemberResource is typed to.
     */
    public async findMembers()
    {
        return await this.with(this.relations.team).query().orderBy(demoUsers.id.asc()).get();
    }

    /** The users on the team of this name: `whereHas()` filters by the relation, and loads nothing. */
    public async findOnTeam(teamName: string)
    {
        const relations = this.relations;

        return await this.query()
            .whereHas(relations.team.where(demoTeams.name.eq(teamName)))
            .orderBy(demoUsers.id.asc())
            .get();
    }
}
