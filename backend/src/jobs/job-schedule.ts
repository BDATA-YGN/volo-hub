/**
 * Use the new default when the setting is empty or still the previous shipped
 * cron. A value an admin chose is left alone.
 */
export function resolveJobCron(
  stored: string | undefined,
  fallback: string,
  legacy?: string,
): string {
  const value = stored?.trim() || '';
  if (!value || (legacy !== undefined && value === legacy)) return fallback;
  return value;
}

/** Same rule for numeric settings such as the aggregate lookback. */
export function resolveJobNumber(
  stored: string | undefined,
  fallback: number,
  legacy?: number,
): number {
  const value = stored?.trim() || '';
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const whole = Math.floor(parsed);
  if (legacy !== undefined && whole === legacy) return fallback;
  return whole;
}
