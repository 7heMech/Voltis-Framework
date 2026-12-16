import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";

type RuleLifetimeMismatchErrorOptions = {
    readonly ruleName: string;
    readonly ruleClassLabel: string;
    readonly registeredLifetime: typeof Lifetime.SINGLETON | typeof Lifetime.REQUEST_SCOPED;
};

/**
 * Thrown when a rule class registered under a name is also registered
 * with the container as a singleton or request-scoped. A rule is built
 * fresh for every use: `configure(parameters)` writes that use's
 * parameters onto the instance, so an instance shared between uses
 * would run one use's check with another's parameters — within a
 * request for a request-scoped class, across concurrent requests for a
 * singleton. Shared or per-request state belongs in a service the rule
 * takes in its constructor.
 */
export class RuleLifetimeMismatchError extends Error
{
    public static readonly displayName: string = "RuleLifetimeMismatchError";

    public readonly ruleName: string;
    public readonly ruleClassLabel: string;
    public readonly registeredLifetime: typeof Lifetime.SINGLETON | typeof Lifetime.REQUEST_SCOPED;

    public constructor(options: RuleLifetimeMismatchErrorOptions)
    {
        super(RuleLifetimeMismatchError.composeMessage(options));
        this.name = "RuleLifetimeMismatchError";
        this.ruleName = options.ruleName;
        this.ruleClassLabel = options.ruleClassLabel;
        this.registeredLifetime = options.registeredLifetime;
    }

    private static composeMessage(options: RuleLifetimeMismatchErrorOptions): string
    {
        const sharing = options.registeredLifetime === Lifetime.SINGLETON
            ? "as a singleton, so one instance would serve every request and a request could run its check with another request's parameters"
            : "as request-scoped, so one instance would serve every use in a request and each use would run with the parameters of whichever use was configured last";

        return (
            `Validation rule '${options.ruleName}' (${options.ruleClassLabel}) is registered with the container ${sharing}. ` +
            "A rule is built fresh for every use, because configure() writes each use's parameters onto the instance. " +
            `Leave ${options.ruleClassLabel} unregistered or register it transient, and move shared or per-request state ` +
            "into a service the rule takes in its constructor."
        );
    }
}
