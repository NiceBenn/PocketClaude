import { formatCost, timelineLabel } from '../utils/costs';

test('RMB costs use the same unit across periods and tolerate missing averages', () => {
  expect(formatCost(undefined)).toBe('—');
  expect(formatCost(null)).toBe('—');
  expect(formatCost(0)).toBe('¥0.00');
  expect(formatCost(3.6)).toBe('¥3.60');
  expect(formatCost(0.005)).toBe('¥0.0050');
});

test('hourly, daily and monthly timeline keys have unambiguous labels', () => {
  expect(timelineLabel('2026-12-28T01')).toBe('01:00');
  expect(timelineLabel('2026-12-28')).toBe('12/28');
  expect(timelineLabel('2026-12')).toBe('2026-12');
});
