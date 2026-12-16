// Composed over `console-app` as `modules/Transfers/Infrastructure/Validation/Rules/DailyLimitRule.ts`.
import type { RuleResult, ValidationContext, ValidationRule } from "#voltis/modules/Validation/main";
import { TransferBudget } from "../../../Application/Services/TransferBudget";

// A named rule taking a request-scoped service in its constructor — the
// shape whose dependency must be the invocation's own instance. It
// records every amount it checks on the budget it was given.
export class DailyLimitRule implements ValidationRule<number>
{
    public readonly name: string = "withinDailyLimit";
    private limit: number = 0;

    public constructor(private readonly budget: TransferBudget) {}

    public configure(parameters: Record<string, unknown>): void
    {
        const limit = parameters["limit"];
        this.limit = typeof limit === "number" ? limit : 0;
    }

    public validate(amount: number, _context: ValidationContext): RuleResult
    {
        this.budget.recordCheck(amount);

        return amount <= this.limit ? true : "The :attribute exceeds the daily limit.";
    }
}
