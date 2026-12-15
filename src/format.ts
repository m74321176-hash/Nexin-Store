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
