export class EnvReader
{
    public read(variableName: string): string | undefined
    {
        return Bun.env[variableName];
    }

    /**
     * A copy of every variable the process's environment holds, the ones
     * Bun read from the application's env files included, for handing on
     * whole to a process this one starts. Each variable is written as an
     * own property of the copy, so one named `__proto__` is copied like
     * any other and never sets the copy's prototype.
     */
    public readAll(): Readonly<Record<string, string>>
    {
        const variables: Array<[string, string]> = [];

        for (const [variableName, value] of Object.entries(Bun.env))
        {
            if (value !== undefined)
            {
                variables.push([variableName, value]);
            }
        }

        return Object.fromEntries(variables);
    }
}
