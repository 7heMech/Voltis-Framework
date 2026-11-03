import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { DemoUserCreatedEvent } from '@modules/DatabaseDemo/Application/Events/DemoUserCreatedEvent';
import { DemoTableBootstrap } from '@modules/DatabaseDemo/Infrastructure/Persistence/DemoTableBootstrap';
import { DemoUserRepository } from '@modules/DatabaseDemo/Infrastructure/Persistence/DemoUserRepository';
import { DemoMemberResource } from '@modules/DatabaseDemo/Interface/Resources/DemoMemberResource';
import { DemoUserResource } from '@modules/DatabaseDemo/Interface/Resources/DemoUserResource';

/**
 * The tier-1 repository at work: a table repository injected straight
 * into the controller, with no interface or mapping between — reads
 * with a relation loaded, a relation filter, and a write staged for
 * the controller's own commit, which announces it with an event.
 */
export class DemoUserControllerDefinition extends Controller
{
    public static readonly displayName: string = 'DemoUserController';

    public constructor(private readonly users: DemoUserRepository)
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        await DemoTableBootstrap.ensureCreated();

        return context.response.json({ data: DemoMemberResource.collection(await this.users.findMembers()) });
    }

    public async onTeam(context: Context): Promise<HttpResponse>
    {
        await DemoTableBootstrap.ensureCreated();

        const teamName = await context.request.paramAs('team', v.string().required());
        const users = await this.users.findOnTeam(teamName);

        return context.response.json({ data: DemoUserResource.collection(users) });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        await DemoTableBootstrap.ensureCreated();

        // A new row: nothing is written until it is staged and committed,
        // and the database fills its id and createdAt on the INSERT.
        const user = this.users.make({ email: `member-${crypto.randomUUID()}@example.com`, plan: 'pro' });

        // The events option's function runs once the INSERT stands, so the
        // id the database assigned is there to read; the event reaches its
        // listeners after the commit, never for a write that failed.
        this.users.stage(user);
        await this.commit({ events: () => [new DemoUserCreatedEvent(this.users.persisted(user).id)] });

        return context.response.json({ data: DemoUserResource.make(this.users.persisted(user)) }, HttpStatus.CREATED);
    }
}

export const DemoUserController = bindController(DemoUserControllerDefinition);
