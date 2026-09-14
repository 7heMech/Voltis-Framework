import type { InferRow } from 'voltis/database';
import type { demoUsers } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoUsersTable';

/** The demo users row as the query builder hands it back — the declaration's own column types. */
type DemoUserRow = InferRow<typeof demoUsers>;

// Resource transforms a row into the API response shape a page carries:
// a page's through() maps every row on its way out while the meta and
// links stay as the paginator built them.
// TODO: extend Resource base class from voltis/http once it exists

export class DemoUserResource
{
    public static from(user: DemoUserRow): object
    {
        return {
            id: user.id,
            email: user.email,
            plan: user.plan,
            teamId: user.teamId,
            joinedAt: user.createdAt,
        };
    }

    public static collection(users: readonly DemoUserRow[]): object[]
    {
        return users.map((user) => DemoUserResource.from(user));
    }
}
