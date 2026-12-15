import { DomainException } from 'voltis/exceptions';

export class EmptyOrderException extends DomainException
{
    public static override readonly displayName: string = 'EmptyOrderException';

    public constructor()
    {
        super('An order needs at least one line.');
        this.name = 'EmptyOrderException';
    }
}
