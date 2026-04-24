export class EnvReader
{
    public read(variableName: string): string | undefined
    {
        return Bun.env[variableName];
    }
}
