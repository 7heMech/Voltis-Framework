import { Resource } from 'voltis/http';
import type { InferRow } from 'voltis/database';
import type { demoUsers } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoUsersTable';

/** The demo users row as the query builder hands it back — the declaration's own column types. */
type DemoUserRow = InferRow<typeof demoUsers>;

// Resource transforms a row into the API response shape a page carries:
// DemoUserResource.page(page) maps every row on its way out while the
// meta and links stay as the paginator built them.
export class DemoUserResource extends Resource<DemoUserRow>
{
    public static readonly displayName: string = 'DemoUserResource';

    public toJson(user: DemoUserRow)
    {
        return {
            id: user.id,
            email: user.email,
            plan: user.plan,
            teamId: user.teamId,
            joinedAt: user.createdAt,
        };
    }
}
