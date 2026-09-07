import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { ExplainPlan, PlanNode } from "@voltis/modules/Database/Query/Execution/Types/ExplainPlan";

/**
 * Turns the driver-parsed `EXPLAIN (FORMAT JSON)` cell — one array
 * holding one object with a `Plan` — into an `ExplainPlan`: every key
 * camel-cased once, the documented keys lifted to typed fields (absent
 * ones `null`), `Plans` recursed, and everything else preserved under
 * `extra`. An output that is not that shape fails loud rather than
 * yielding a plan with nothing in it.
 */
export class ExplainPlanParser
{
    public static parse(explainOutput: unknown): ExplainPlan
    {
        const root = Array.isArray(explainOutput) ? explainOutput[0] : explainOutput;

        if (ExplainPlanParser.isRecord(root) === false || ExplainPlanParser.isRecord(root["Plan"]) === false)
        {
            throw new QueryBuildError("explain returned an unexpected shape — expected a JSON plan holding a 'Plan' object");
        }

        const { Plan: planNode, ...remaining } = root;
        const { planningTime, executionTime, triggers, ...extra } = ExplainPlanParser.camelCaseKeys(remaining);

        return {
            plan: ExplainPlanParser.parseNode(planNode),
            planningTimeMs: ExplainPlanParser.numberOrNull(planningTime),
            executionTimeMs: ExplainPlanParser.numberOrNull(executionTime),
            triggers: Array.isArray(triggers) ? triggers : null,
            extra,
        };
    }

    private static parseNode(rawNode: unknown): PlanNode
    {
        if (ExplainPlanParser.isRecord(rawNode) === false)
        {
            throw new QueryBuildError("explain returned a plan node that is not an object");
        }

        const {
            nodeType, relationName, alias, startupCost, totalCost, planRows, planWidth,
            actualStartupTime, actualTotalTime, actualRows, actualLoops,
            filter, indexName, indexCond, joinType, hashCond, sortKey, plans, ...extra
        } = ExplainPlanParser.camelCaseKeys(rawNode);

        return {
            nodeType: typeof nodeType === "string" ? nodeType : "Unknown",
            relationName: ExplainPlanParser.stringOrNull(relationName),
            alias: ExplainPlanParser.stringOrNull(alias),
            startupCost: ExplainPlanParser.numberOrNull(startupCost),
            totalCost: ExplainPlanParser.numberOrNull(totalCost),
            planRows: ExplainPlanParser.numberOrNull(planRows),
            planWidth: ExplainPlanParser.numberOrNull(planWidth),
            actualStartupTime: ExplainPlanParser.numberOrNull(actualStartupTime),
            actualTotalTime: ExplainPlanParser.numberOrNull(actualTotalTime),
            actualRows: ExplainPlanParser.numberOrNull(actualRows),
            actualLoops: ExplainPlanParser.numberOrNull(actualLoops),
            filter: ExplainPlanParser.stringOrNull(filter),
            indexName: ExplainPlanParser.stringOrNull(indexName),
            indexCond: ExplainPlanParser.stringOrNull(indexCond),
            joinType: ExplainPlanParser.stringOrNull(joinType),
            hashCond: ExplainPlanParser.stringOrNull(hashCond),
            sortKey: Array.isArray(sortKey) && sortKey.every((key) => typeof key === "string") ? sortKey : null,
            plans: Array.isArray(plans) ? plans.map((child) => ExplainPlanParser.parseNode(child)) : [],
            extra,
        };
    }

    /** `Node Type` → `nodeType`, `I/O Read Time` → `ioReadTime`: split on anything that is not a letter or digit, lower the first word, capitalise the rest. */
    private static camelCaseKeys(record: Record<string, unknown>): Record<string, unknown>
    {
        const camelCased: Record<string, unknown> = {};

        for (const [key, value] of Object.entries(record))
        {
            camelCased[ExplainPlanParser.camelCase(key)] = value;
        }

        return camelCased;
    }

    private static camelCase(key: string): string
    {
        const words = key.split(/[^A-Za-z0-9]+/).filter((word) => word.length > 0);

        return words
            .map((word, index) => index === 0 ? word.toLowerCase() : `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}`)
            .join("");
    }

    private static isRecord(value: unknown): value is Record<string, unknown>
    {
        return typeof value === "object" && value !== null && Array.isArray(value) === false;
    }

    private static numberOrNull(value: unknown): number | null
    {
        return typeof value === "number" && Number.isFinite(value) ? value : null;
    }

    private static stringOrNull(value: unknown): string | null
    {
        return typeof value === "string" ? value : null;
    }
}
