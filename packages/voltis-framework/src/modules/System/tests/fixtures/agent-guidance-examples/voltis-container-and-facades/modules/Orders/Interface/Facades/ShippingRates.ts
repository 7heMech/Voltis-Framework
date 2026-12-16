import type { ShippingRateCalculator } from '@modules/Orders/Application/Services/ShippingRateCalculator';

export abstract class ShippingRates
{
    public static bind(_service: ShippingRateCalculator): void {}
}
