import { CycleA } from "./CycleA";

export class CycleB
{
    public constructor(cycleA: CycleA)
    {
        void cycleA;
    }
}
