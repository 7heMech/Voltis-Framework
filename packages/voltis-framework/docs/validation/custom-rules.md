# Custom rules

For domain-specific validation that isn't covered by the built-in rules, you can register a named custom rule and reference it in any schema. Custom rules are **classes** resolved through the DI container, so they can constructor-inject framework services (a database connection, a mailer, etc.) the way any other userland class does.

The chain-time API is `.rule(name, parameters?)`:

```typescript
v.string().required().email().rule('uniqueEmail', { table: 'users', column: 'email' });
```

---

## Defining a rule class

A custom rule implements the `ValidationRule` interface. Required: `name` and `validate(value, context)`. Optional: `configure(parameters)` (called with the per-call params from the chain method) and `placeholders()` (provides `:placeholder` values for default messages).

```typescript
// modules/User/Infrastructure/Validation/Rules/UniqueEmailRule.ts
import type { ValidationRule, RuleResult, ValidationContext } from 'voltis/validation';

type UniqueEmailParams = { ignoreUserId?: string };

export class UniqueEmailRule implements ValidationRule<string>
{
    public readonly name: string = 'uniqueEmail';
    private parameters: UniqueEmailParams = {};

    public constructor(private readonly userRepository: UserRepository)
    {
        // DI: any service registered on the container can be injected here.
    }

    public configure(parameters: Record<string, unknown>): void
    {
        this.parameters = parameters as UniqueEmailParams;
    }

    public placeholders(): Record<string, unknown>
    {
        return { ignoreUserId: this.parameters.ignoreUserId ?? '' };
    }

    public async validate(value: string, _context: ValidationContext): Promise<RuleResult>
    {
        const existing = await this.userRepository.findByEmail(value);

        if (existing === null)
        {
            return true;
        }

        if (existing.id === this.parameters.ignoreUserId)
        {
            return true;
        }

        return 'This email address is already in use.';
    }
}
```

Key points:

- `name` is the lookup key used by `.rule(name, params)`. Stays constant.
- The **constructor** receives DI dependencies — anything bound on the framework's `ServiceContainer` is injectable.
- `configure(parameters)` is called by the framework after the rule is resolved, passing the chain-time parameters. Store them on instance fields for `validate()` to read.
- `validate(value, context)` returns `true` (pass), a string (failure message), or a `Promise` resolving to either. Async rules compose naturally — the whole validation pipeline awaits.
- `placeholders()` is optional; values returned here are substituted into the failure message (so the default message can reference `:ignoreUserId`, etc.).

### Where rule classes live

By convention, custom rules live alongside the module that owns them, inside the `Infrastructure` layer:

```
modules/
  User/
    Infrastructure/
      Validation/
        Rules/
          UniqueEmailRule.ts
          ExistsRule.ts
```

App-wide rules (used across multiple modules) live in `shared/Infrastructure/Validation/Rules/`.

The `Infrastructure` layer is the natural home because most non-trivial custom rules depend on infrastructure-layer services (database, storage, third-party APIs).

---

## Registering a rule

There are two ways to register a rule's name on the framework's global `RuleRegistry`.

### Service provider (recommended for production code)

Register the rule's name on the `RuleRegistry` from the module's service provider — there's nothing to bind on the container, since concrete classes auto-resolve via Voltis's AST-built dependency map:

```typescript
// modules/User/Infrastructure/Providers/UserServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { RuleRegistry } from 'voltis/validation';
import { UniqueEmailRule } from '@modules/User/Infrastructure/Validation/Rules/UniqueEmailRule';

export class UserServiceProvider extends ServiceProvider
{
    public override async boot(container: ServiceContainer): Promise<void>
    {
        const registry = await container.resolve<RuleRegistry>('RuleRegistry');
        registry.register('uniqueEmail', UniqueEmailRule);
    }
}
```

`boot()` runs after every module has registered its bindings, so the `RuleRegistry` singleton is guaranteed to exist by the time you reach for it.

#### Why no `container.bind(UniqueEmailRule)` call?

Voltis builds a type-dependency map from the TypeScript AST at boot time. Concrete classes — including custom rules and their constructor dependencies (`UserRepository`, etc.) — are auto-resolved from that map without an explicit binding. `container.bind(...)` is reserved for **interface → concrete** mappings, where the framework can't otherwise tell which implementation an interface name should resolve to.

If a rule constructor-injects an INTERFACE (e.g. `UserRepositoryInterface`), bind that interface to its concrete elsewhere in the module's `register()`:

```typescript
public override register(container: ServiceContainer): void
{
    container.bind('UserRepositoryInterface', UserRepository);
}
```

The rule itself still doesn't need binding — the auto-resolution will pick it up.

### `v.extend(name, RuleClass)` — convenience shortcut

For app-level wiring that doesn't need a full service provider, `v.extend(...)` is a one-liner equivalent:

```typescript
import { v } from 'voltis/validation';
import { UniqueEmailRule } from '@app/shared/Validation/Rules/UniqueEmailRule';

v.extend('uniqueEmail', UniqueEmailRule);
```

`v.extend(...)` resolves the framework-global `RuleRegistry` and calls `register(name, RuleClass)` on it. It must be called AFTER the framework has booted (i.e. inside a module's `boot()` hook or later) — calling it during `register()` or at module load time throws because the registry singleton isn't published yet.

Both registration paths are equivalent. Use the service-provider pattern when the surrounding module already has a service provider; use `v.extend(...)` for one-off registrations where a service provider would be overkill.

---

## Using a registered rule

Once a name is registered, any field can reference it via `.rule(name, parameters?)`:

```typescript
v.schema({
    email: v.string().required().email().rule('uniqueEmail'),
});

// With parameters:
v.schema({
    email: v.string().required().email().rule('uniqueEmail', { ignoreUserId: this.userId }),
});
```

At validation time, the framework:

1. Looks up `uniqueEmail` on the `RuleRegistry` → finds `UniqueEmailRule` class.
2. Resolves the class via the DI container — constructor dependencies are satisfied automatically.
3. Calls `configure(parameters)` on the resolved instance with the chain-time params.
4. Calls `validate(value, context)` and awaits the result.

The chain method can be called with or without parameters. Rules that don't take any params can omit the second argument.

### Multiple parameters

Parameters are passed as a record of arbitrary keys:

```typescript
v.string().rule('unique', { table: 'users', column: 'email', ignore: this.id });
v.string().rule('inEnum', { values: ['admin', 'user', 'guest'] });
```

The rule's `configure(parameters)` decides how to consume them. Type the parameter map narrowly inside the rule class (e.g. `parameters as UniqueParams`) so the rule body stays type-safe.

---

## Inline custom checks: `.custom(fn)`

For one-off checks that don't warrant a full class, use `.custom(fn)`:

```typescript
v.schema({
    score: v.number().required().custom(function(value)
    {
        if (value === 13)
        {
            return 'Score 13 is unlucky.';
        }
        return true;
    }),
});
```

The function receives the parsed value (already type-checked) and returns `true` (pass) or a string message (fail). Async predicates are supported — return a `Promise<true | string>`.

`.custom(fn)` doesn't go through the registry or DI. Use it for:

- Inline checks that won't be reused.
- Cases where a closure capturing local state is more natural than a class.
- Prototyping a rule before extracting it into a registered class.

`.message(text)` doesn't apply to `.custom()` — the function's return string IS the message. To customise a message from outside, use the `<fieldPath>.custom` key in `RequestValidation.messages()`.

---

## Stub rules — pre-registered names

The framework ships several stub rule names that are registered on the `RuleRegistry` but currently throw at runtime because the work to implement them is still ahead:

- **Database**: `unique`, `exists` — coming soon.
- **File**: `image`, `mimes`, `mimeTypes`, `dimensions`, `fileSize`, `extensions` — coming soon.
- **Phone**: `phone` — coming soon.

You can write `v.string().rule('unique', { table: 'users' })` today, but validation will throw at runtime with a clear "not yet implemented" error. The chain-time API is stable — once each implementation ships, the rule body fills in and no userland API changes.

If you need any of these now, write a custom rule with the same name and parameters — the registration will overwrite the stub.

---

## Lifecycle: rule resolution and DI

Every `.rule(name, parameters)` call creates a deferred reference (`{ name, parameters }`) on the field. At validation time, the schema asks the framework-global rule resolver to materialise each one:

1. `RuleRegistry.classFor(name)` → returns the registered class.
2. `ServiceContainer.resolve(class)` → constructs an instance with DI applied.
3. `instance.configure(parameters)` → injects the chain-time params.
4. The instance is appended to the field's effective rule list and runs in order.

This means each validation call gets a fresh rule instance (unless the rule class is registered as a singleton on the container), so rules can carry per-call state safely without worrying about shared mutable state across requests.

### Async-safe by default

Rule resolution happens at the start of a field's `runValidation` — so by the time any rules run, every deferred reference has been resolved and configured. The DI roundtrip is `await`ed, so any async dependency resolution (factory rules, request-scoped services) works without ceremony.

---

## Where the framework finds the resolver

The validation module publishes the rule resolver to a global accessor during framework boot (in `ValidationFrameworkModule`). `RequestValidation.validateAgainst(...)` reads it from the global so the controller call site (`request.validate(MyRequest)`) doesn't need DI plumbing.

This is the same pattern the Logging module uses for `log()`. The accessor is internal — userland never calls it directly.

If you're running validation outside an HTTP request (e.g. in a console command or a unit test), you can pass an explicit resolver as the second argument to `RequestValidation.validateAgainst(rawData, resolveNamedRule)`. For ad-hoc use without DI, leave the parameter off — the schema will throw a clear error if you reference a named rule with no resolver available.

---

## Putting it all together

A complete example: register a unique-email rule, use it in a Form Request.

```typescript
// modules/User/Infrastructure/Validation/Rules/UniqueEmailRule.ts
export class UniqueEmailRule implements ValidationRule<string>
{
    public readonly name: string = 'uniqueEmail';
    private parameters: { ignoreUserId?: string } = {};

    public constructor(private readonly userRepository: UserRepository) {}

    public configure(parameters: Record<string, unknown>): void
    {
        this.parameters = parameters as { ignoreUserId?: string };
    }

    public async validate(value: string): Promise<RuleResult>
    {
        const existing = await this.userRepository.findByEmail(value);
        if (existing === null) return true;
        if (existing.id === this.parameters.ignoreUserId) return true;
        return 'This email address is already in use.';
    }
}

// modules/User/Infrastructure/Providers/UserServiceProvider.ts
public override async boot(container: ServiceContainer): Promise<void>
{
    const registry = await container.resolve<RuleRegistry>('RuleRegistry');
    registry.register('uniqueEmail', UniqueEmailRule);
}

// modules/User/Interface/Requests/CreateUserRequest.ts
export class CreateUserRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().required().email().rule('uniqueEmail'),
            name:  v.string().required().min(2),
        });
    }
}

// modules/User/Interface/Controllers/UserController.ts
public async store(context: Context): Promise<HttpResponse>
{
    const data = await context.request.validate(CreateUserRequest);
    await this.userService.create(data);
    return context.response.json({ created: true });
}
```

The `uniqueEmail` rule's `validate()` is async, so the controller's `request.validate(...)` awaits the DNS check and the database lookup naturally. The 422 response on duplicate email lands without any extra rendering code.
