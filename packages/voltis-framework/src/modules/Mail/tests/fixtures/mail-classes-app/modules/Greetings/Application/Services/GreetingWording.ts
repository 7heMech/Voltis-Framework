/**
 * The words a greeting mail opens with. A mail class takes it through its
 * constructor, so a case can see that the container built the mail with
 * its dependency, and how many times.
 */
export class GreetingWording
{
    private static instancesBuilt: number = 0;

    public constructor()
    {
        GreetingWording.instancesBuilt += 1;
    }

    /** How many instances the container has built since the count was last reset. */
    public static get builtCount(): number
    {
        return GreetingWording.instancesBuilt;
    }

    public static resetBuiltCount(): void
    {
        GreetingWording.instancesBuilt = 0;
    }

    public openingFor(name: string): string
    {
        return `Hello ${name}`;
    }
}
