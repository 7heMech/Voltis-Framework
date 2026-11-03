import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';

// Announced by DemoUserController.store() on the commit that writes the
// user. A table repository's row records no domain events, so the commit
// declares this one itself, once the database has assigned the id.
export class DemoUserCreatedEvent extends ApplicationEvent
{
    public static override readonly displayName: string = 'DemoUserCreatedEvent';

    public constructor(public readonly userId: number)
    {
        super();
    }
}
