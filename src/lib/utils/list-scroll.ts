const STORAGE_KEY = 'marcus-list-scroll:v1';
const VIEWPORT_WIDTH_TOLERANCE = 16;

export type SectionListPath = '/blog' | '/share';

export type ListScrollSnapshot = {
  scrollY: number;
  cardHref: string;
  cardTopOffset: number;
  viewportWidth: number;
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

type ClickEventLike = {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
};

type PendingRestore =
  | { path: string; mode: 'snapshot' }
  | { path: string; mode: 'top' };

const memorySnapshots = new Map<string, ListScrollSnapshot>();
let navReturnSection: SectionListPath | null = null;
let pendingRestore: PendingRestore | null = null;

function hasUnsafePathChars(pathname: string): boolean {
  return (
    !pathname.startsWith('/') ||
    pathname.includes('?') ||
    pathname.includes('#') ||
    pathname.includes('..') ||
    pathname.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(pathname)
  );
}

/** 仅允许本站列表路由进入滚动位置记忆白名单。 */
export function isListPath(pathname: string): boolean {
  if (hasUnsafePathChars(pathname)) return false;
  return (
    pathname === '/blog' ||
    pathname === '/share' ||
    (pathname.startsWith('/tags/') && pathname.length > '/tags/'.length)
  );
}

export function isSectionListPath(pathname: string): pathname is SectionListPath {
  return pathname === '/blog' || pathname === '/share';
}

export function parentSectionForArticle(pathname: string): SectionListPath | null {
  if (hasUnsafePathChars(pathname)) return null;
  if (pathname.startsWith('/blog/') && pathname.length > '/blog/'.length) return '/blog';
  if (pathname.startsWith('/share/') && pathname.length > '/share/'.length) return '/share';
  return null;
}

export function isSafeCardHref(href: string): boolean {
  if (hasUnsafePathChars(href)) return false;
  return parentSectionForArticle(href) !== null;
}

/** 仅处理普通主按键/回车点击，绝不拦截带修饰键或中键打开新标签页的原生行为。 */
export function isPlainPrimaryClick(event: ClickEventLike): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function sanitizeSnapshot(raw: unknown): ListScrollSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<ListScrollSnapshot>;
  if (
    typeof candidate.scrollY !== 'number' ||
    !Number.isFinite(candidate.scrollY) ||
    candidate.scrollY < 0 ||
    typeof candidate.cardHref !== 'string' ||
    !isSafeCardHref(candidate.cardHref) ||
    typeof candidate.cardTopOffset !== 'number' ||
    !Number.isFinite(candidate.cardTopOffset) ||
    typeof candidate.viewportWidth !== 'number' ||
    !Number.isFinite(candidate.viewportWidth) ||
    candidate.viewportWidth <= 0
  ) {
    return null;
  }
  return {
    scrollY: Math.round(candidate.scrollY),
    cardHref: candidate.cardHref,
    cardTopOffset: Math.round(candidate.cardTopOffset),
    viewportWidth: Math.round(candidate.viewportWidth),
  };
}

function readAllSnapshots(storage: StorageLike | null = getDefaultStorage()): Map<string, ListScrollSnapshot> {
  const merged = new Map(memorySnapshots);
  if (!storage) return merged;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return merged;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return merged;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isListPath(key)) continue;
      const clean = sanitizeSnapshot(value);
      if (clean) merged.set(key, clean);
    }
  } catch {
    // 隐私模式或存储数据损坏时回退至内存态，不阻断页面导航。
  }
  return merged;
}

function persistAllSnapshots(
  snapshots: Map<string, ListScrollSnapshot>,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  memorySnapshots.clear();
  for (const [key, value] of snapshots) {
    memorySnapshots.set(key, value);
  }
  if (!storage) return;
  try {
    const record: Record<string, ListScrollSnapshot> = {};
    for (const [key, value] of snapshots) {
      record[key] = value;
    }
    storage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // 写入配额受限或隐私模式拒绝写入时保留内存快照，单会话内依然生效。
  }
}

export function saveListScrollSnapshot(
  listPath: string,
  snapshot: ListScrollSnapshot,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!isListPath(listPath)) return;
  const clean = sanitizeSnapshot(snapshot);
  if (!clean) return;
  const snapshots = readAllSnapshots(storage);
  snapshots.set(listPath, clean);
  persistAllSnapshots(snapshots, storage);
  // 只有从 /blog 或 /share 点击文章进入子页时才激活对应的顶栏返回恢复；从 /tags/* 进入则清空顶栏返回态。
  navReturnSection = isSectionListPath(listPath) ? listPath : null;
}

export function getListScrollSnapshot(
  listPath: string,
  storage: StorageLike | null = getDefaultStorage(),
): ListScrollSnapshot | null {
  if (!isListPath(listPath)) return null;
  return readAllSnapshots(storage).get(listPath) ?? null;
}

export function clearListScrollSnapshot(
  listPath: string,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!isListPath(listPath)) return;
  const snapshots = readAllSnapshots(storage);
  if (snapshots.delete(listPath)) {
    persistAllSnapshots(snapshots, storage);
  }
  if (navReturnSection === listPath) {
    navReturnSection = null;
  }
  if (pendingRestore?.path === listPath) {
    pendingRestore = null;
  }
}

export function clearNavReturnSection(): void {
  navReturnSection = null;
}

export function getNavReturnSection(): SectionListPath | null {
  return navReturnSection;
}

/** 离开当前栏目进入其他顶层区域或跨栏文章时，清除陈旧的顶栏返回记忆。 */
export function syncNavigationPath(pathname: string): void {
  if (!navReturnSection) return;
  if (pathname === navReturnSection || parentSectionForArticle(pathname) === navReturnSection) {
    return;
  }
  navReturnSection = null;
}

export function canRestoreSectionReturn(
  currentPathname: string,
  targetHref: string,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!isSectionListPath(targetHref)) return false;
  if (parentSectionForArticle(currentPathname) !== targetHref) return false;
  if (navReturnSection !== targetHref) return false;
  return getListScrollSnapshot(targetHref, storage) !== null;
}

export function armListScrollRestore(listPath: string): void {
  pendingRestore = isListPath(listPath) ? { path: listPath, mode: 'snapshot' } : null;
}

export function armListScrollTop(listPath: string): void {
  pendingRestore = isListPath(listPath) ? { path: listPath, mode: 'top' } : null;
}

export function clearPendingListScrollRestore(): void {
  pendingRestore = null;
}

export type PendingListScrollAction =
  | { mode: 'snapshot'; snapshot: ListScrollSnapshot }
  | { mode: 'top' };

export function consumePendingListScrollRestore(
  listPath: string,
  storage: StorageLike | null = getDefaultStorage(),
): PendingListScrollAction | null {
  if (!isListPath(listPath) || pendingRestore?.path !== listPath) return null;
  const action = pendingRestore;
  pendingRestore = null;
  if (action.mode === 'top') {
    return { mode: 'top' };
  }
  const snapshot = getListScrollSnapshot(listPath, storage);
  return snapshot ? { mode: 'snapshot', snapshot } : null;
}

/** 读取元素相对文档顶部的布局坐标，不受入场 fade-up 或悬停 translate 动效偏移影响。 */
export function getDocumentTop(element: HTMLElement): number {
  let top = 0;
  let node: HTMLElement | null = element;
  while (node) {
    top += node.offsetTop;
    node = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
  }
  return top;
}

/** 根据视口宽度变化决定按像素精确恢复还是按原文章卡片位置锚定，并始终夹紧到有效滚动区间。 */
export function computeRestoredScrollY(params: {
  snapshot: ListScrollSnapshot;
  currentViewportWidth: number;
  maxScroll: number;
  cardDocumentTop: number | null;
}): number {
  const { snapshot, currentViewportWidth, maxScroll, cardDocumentTop } = params;
  const clampedMax = Math.max(0, Math.round(maxScroll));
  const widthChanged = Math.abs(currentViewportWidth - snapshot.viewportWidth) > VIEWPORT_WIDTH_TOLERANCE;
  const rawTarget =
    widthChanged && cardDocumentTop !== null
      ? cardDocumentTop - snapshot.cardTopOffset
      : snapshot.scrollY;
  return Math.min(clampedMax, Math.max(0, Math.round(rawTarget)));
}

/** 仅供单元测试重置模块内存态。 */
export function resetListScrollStateForTests(): void {
  memorySnapshots.clear();
  navReturnSection = null;
  pendingRestore = null;
}
