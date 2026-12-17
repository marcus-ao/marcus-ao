/** 发布日期表示日历日，解析、排序和显示都不受构建机时区影响。 */
export function toPostDate(date?: string): Date | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000-')) return null;
  const value = new Date(date + 'T00:00:00Z');
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date ? value : null;
}

export function toPostTimestamp(date?: string): number {
  return toPostDate(date)?.getTime() ?? 0;
}

export function formatPostDate(date: string | undefined, locale: string, options: Intl.DateTimeFormatOptions) {
  const value = toPostDate(date);
  return value ? new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(value) : '';
}
