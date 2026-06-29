import type { InputTransform } from "@voltis/modules/Http/main";
import { MarkerService } from "../../Infrastructure/Services/MarkerService";

/**
 * A userland input transform with a REQUIRED constructor dependency. It is the
 * load-bearing fixture for the DI feature: listing it on the kernel's
 * `inputTransforms` field must (a) type-check — a transform whose constructor
 * takes a service is assignable to `InputTransformReference` — and (b) actually
 * receive `MarkerService` injected when the kernel resolves it through the
 * container at request time.
 *
 * Its effect is deliberately observable over the wire: it prepends the injected
 * service's marker to the body's `marked` string field. If the dependency were
 * NOT injected the transform could not be constructed at all (the container would
 * fail to satisfy the required parameter), so a successful, correctly-prefixed
 * response is direct proof the injection happened.
 *
 * The class lives under `Interface/InputTransforms/` inside an AST-scanned module,
 * so it resolves via the dependency-map path exactly like a controller — no
 * framework-singleton registration, unlike the built-ins.
 */
export class PrefixMarkedField implements InputTransform
{
    private readonly markerService: MarkerService;

    public constructor(markerService: MarkerService)
    {
        this.markerService = markerService;
    }

    public apply(input: unknown): unknown
    {
        if (input !== null && typeof input === "object" && "marked" in input)
        {
            const record = input as Record<string, unknown>;

            if (typeof record.marked === "string")
            {
                record.marked = `${this.markerService.marker()}${record.marked}`;
            }
        }

        return input;
    }
}
