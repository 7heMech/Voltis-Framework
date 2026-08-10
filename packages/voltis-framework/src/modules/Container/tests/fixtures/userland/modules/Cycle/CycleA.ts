import { CycleB } from "./CycleB";

export class CycleA
{
    public constructor(cycleB: CycleB)
    {
        void cycleB;
    }
}
