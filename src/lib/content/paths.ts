/** 文件、清单和路由共享同一套段规则。字面百分号可用，已编码的文件名会有二义性。 */
export function validSegment(value: string) {
  return !!value && value === value.trim() && !value.startsWith('.') && !value.endsWith('.')
    && !/[\\/?#]|%[0-9a-f]{2}|\p{Cc}|\p{Cs}/iu.test(value);
}

export function safeSegments(path: string): string[] | null {
  const segments = path.normalize('NFC').split('/');
  return segments.every(validSegment) ? segments : null;
}

export function compareKeys(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function externalUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^https?:\/\/[^/]/i.test(value) || /[\\\s]|\p{Cc}/u.test(value)) return;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || !parsed.hostname) return;
    return parsed.href;
  } catch {
    return;
  }
}
