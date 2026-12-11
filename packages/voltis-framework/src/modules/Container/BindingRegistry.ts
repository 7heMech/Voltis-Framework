import type { Binding } from "#voltis/modules/Container/Types/Binding";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceToken } from "#voltis/modules/Container/Types/ServiceToken";

export class BindingRegistry
{
    private readonly stringTokenBindings: Map<string, Binding>;
    private readonly constructorTokenBindings: Map<ServiceConstructor, Binding>;

    public constructor()
    {
        this.stringTokenBindings = new Map();
        this.constructorTokenBindings = new Map();
    }

    public register(binding: Binding): void
    {
        if (typeof binding.token === "string")
        {
            this.assertStringTokenNotAlreadyRegistered(binding.token);
            this.stringTokenBindings.set(binding.token, binding);
            return;
        }

        this.assertConstructorTokenNotAlreadyRegistered(binding.token);
        this.constructorTokenBindings.set(binding.token, binding);
    }

    public findByToken(token: ServiceToken): Binding | null
    {
        if (typeof token === "string")
        {
            return this.stringTokenBindings.get(token) ?? null;
        }

        return this.constructorTokenBindings.get(token) ?? null;
    }

    public has(token: ServiceToken): boolean
    {
        return this.findByToken(token) !== null;
    }

    public allBindings(): readonly Binding[]
    {
        return [...this.stringTokenBindings.values(), ...this.constructorTokenBindings.values()];
    }

    private assertStringTokenNotAlreadyRegistered(stringToken: string): void
    {
        if (!this.stringTokenBindings.has(stringToken))
        {
            return;
        }

        throw new Error(
            `Service container already has a binding for string token '${stringToken}'. ` +
            `Overriding bindings is not supported.`
        );
    }

    private assertConstructorTokenNotAlreadyRegistered(constructorToken: ServiceConstructor): void
    {
        if (!this.constructorTokenBindings.has(constructorToken))
        {
            return;
        }

        throw new Error(
            `Service container already has a binding for constructor token '${constructorToken.name}'. ` +
            `Overriding bindings is not supported.`
        );
    }
}
