import type {ProfitMarginSettings, ProfitMarginTier} from './types.ts';

export function roundSypAmount(value: number, decimals = 10): number {
  if (!Number.isFinite(value)) return 0;
  const fixed = Number(value.toFixed(decimals));
  return Object.is(fixed, -0) ? 0 : fixed;
}

export function calculateOrderTotal(unitPrice: number, qty: number): number {
  if (
    !Number.isFinite(unitPrice) ||
    !Number.isFinite(qty) ||
    unitPrice <= 0 ||
    qty <= 0
  ) {
    return 0;
  }
  return roundSypAmount(unitPrice * qty, 10);
}

export function formatSypAmount(value: number): string {
  const normalized = roundSypAmount(value, 10);
  if (!Number.isFinite(normalized) || normalized === 0) {
    return '0';
  }
  return normalized.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 10,
  });
}

export function resolveProfitMarginForPrice(
  supplierPrice: number,
  settings: ProfitMarginSettings,
): {percent: number; matchedTier: ProfitMarginTier | null} {
  if (!Number.isFinite(supplierPrice) || supplierPrice <= 0) {
    return {percent: 0, matchedTier: null};
  }

  if (settings.mode === 'tiered') {
    const sortedTiers = [...settings.tiers].sort((a, b) => {
      if (a.minPrice !== b.minPrice) return a.minPrice - b.minPrice;
      const aMax = a.maxPrice ?? Number.POSITIVE_INFINITY;
      const bMax = b.maxPrice ?? Number.POSITIVE_INFINITY;
      return aMax - bMax;
    });

    for (const tier of sortedTiers) {
      const minOk = supplierPrice >= tier.minPrice;
      const maxOk = tier.maxPrice === null || supplierPrice <= tier.maxPrice;
      if (minOk && maxOk) {
        const pct =
          Number.isFinite(tier.percent) && tier.percent >= 0 ? tier.percent : 0;
        return {percent: pct, matchedTier: tier};
      }
    }
    return {percent: 0, matchedTier: null};
  }

  const fixed =
    Number.isFinite(settings.fixedPercent) && settings.fixedPercent >= 0
      ? settings.fixedPercent
      : 0;
  return {percent: fixed, matchedTier: null};
}

export function applyProfitMargin(
  supplierPrice: number,
  settings: ProfitMarginSettings,
): number {
  if (!Number.isFinite(supplierPrice) || supplierPrice <= 0) {
    return 0;
  }
  const {percent} = resolveProfitMarginForPrice(supplierPrice, settings);
  return roundSypAmount(supplierPrice * (1 + percent / 100), 10);
}

