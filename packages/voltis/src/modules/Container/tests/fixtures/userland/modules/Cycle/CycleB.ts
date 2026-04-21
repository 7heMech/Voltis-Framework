import { CycleA } from "./CycleA";

export class CycleB
{
    public constructor(private readonly cycleA: CycleA)
    {
    }
}
