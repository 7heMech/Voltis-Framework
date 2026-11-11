import { AccountEvent } from "./AccountEvent";

// An application event whose one field holds whatever a case puts in it:
// plain data, a value object, a cycle, or an object the ORM handed out.
export class AccountNotedEvent extends AccountEvent
{
    public constructor(public readonly detail: unknown)
    {
        super();
    }
}
