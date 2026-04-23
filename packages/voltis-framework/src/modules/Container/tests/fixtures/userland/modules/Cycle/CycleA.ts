import { CycleB } from "./CycleB";

export class CycleA
{
    public constructor(private readonly cycleB: CycleB)
    {
    }
}
