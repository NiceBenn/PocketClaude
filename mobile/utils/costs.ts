/** All dashboard and session rates are in RMB per million tokens. */
export function formatCost(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const precision = value !== 0 && Math.abs(value) < 0.01 ? 4 : decimals;
  return '¥' + value.toFixed(precision);
}

export function timelineLabel(key: string): string {
  if (key.includes('T')) return key.slice(11, 13) + ':00';
  return key.length === 7 ? key : key.slice(5).replace('-', '/');
}
