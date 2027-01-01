'use client';

import { usePathname, useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ArrowUpRight, Calendar, Search, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import type { SearchDefaultItem } from '@/lib/search/pagefind-index';
import {
  loadPagefind,
  searchPagefind,
  type PagefindHit,
} from '@/lib/search/pagefind-client';
import { hasOpenModal } from '@/lib/utils/modal-controller';
import { clearNavReturnSection } from '@/lib/utils/list-scroll';

const labels = {
  clear: 'Clear',
  close: 'Close search',
  loadFailed: 'Search index could not be loaded.',
  loading: 'Searching…',
  noResults: 'No results',
  placeholder: 'Search posts…',
  retry: 'Retry',
  search: 'Search',
  searchPosts: 'Search posts',
  hint: 'Use Up or Down to choose a result and Enter to open it.',
  sectionLabels: {
    blog: 'Blog',
    share: 'Share',
  },
} as const;

function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName.toLowerCase();
  return (
    target.isContentEditable ||
    tagName === 'input' ||
    tagName === 'select' ||
    tagName === 'textarea' ||
    Boolean(target.closest('[contenteditable="true"], [role="textbox"]'))
  );
}

type SearchCommandDialogProps = {
  revision?: string;
  defaultItems?: SearchDefaultItem[];
};

type DisplayResult = SearchDefaultItem & {
  excerptSegments?: PagefindHit['excerptSegments'];
};

export default function SearchCommandDialog({
  revision = '',
  defaultItems = [],
}: SearchCommandDialogProps) {
  const pathname = usePathname();
  return (
    <SearchLauncher
      key={pathname}
      revision={revision}
      defaultItems={defaultItems}
    />
  );
}

function SearchLauncher({
  revision,
  defaultItems,
}: {
  revision: string;
  defaultItems: SearchDefaultItem[];
}) {
  const dialogId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'k' ||
        isEditableShortcutTarget(event.target) ||
        open ||
        hasOpenModal() ||
        Boolean(document.querySelector('[role="dialog"], dialog[open]'))
      ) {
        return;
      }
      event.preventDefault();
      const active = document.activeElement;
      returnFocusRef.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : triggerRef.current;
      setOpen(true);
    }

    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [open]);

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="icon"
        data-slot="search-trigger"
        className="ml-auto mr-2 size-7 rounded-full p-0 compact:size-11"
        title={labels.search}
        aria-label={labels.search}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => {
          returnFocusRef.current = triggerRef.current;
          setOpen(true);
        }}
      >
        <Search className="size-[19px]" aria-hidden="true" />
      </Button>

      {open && (
        <SearchDialogBody
          dialogId={dialogId}
          revision={revision}
          defaultItems={defaultItems}
          returnFocusRef={returnFocusRef}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SearchDialogBody({
  dialogId,
  revision,
  defaultItems,
  returnFocusRef,
  onClose,
}: {
  dialogId: string;
  revision: string;
  defaultItems: SearchDefaultItem[];
  returnFocusRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const justComposedRef = useRef(false);
  const composeTimerRef = useRef<number | null>(null);
  const requestSeqRef = useRef(0);

  const [query, setQuery] = useState('');
  const [preloadFailed, setPreloadFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [selectedValue, setSelectedValue] = useState(defaultItems[0]?.href ?? '');
  const [searchState, setSearchState] = useState<{
    term: string;
    revision: string;
    retryCount: number;
    status: 'done' | 'error';
    hits: PagefindHit[];
  } | null>(null);

  useEffect(() => {
    return () => {
      if (composeTimerRef.current !== null) {
        window.clearTimeout(composeTimerRef.current);
      }
    };
  }, []);

  // 弹层打开时静默预热 Pagefind 模块，空查询下立即展示服务端默认文章列表。
  useEffect(() => {
    let cancelled = false;
    void loadPagefind(revision)
      .then(() => {
        if (!cancelled) setPreloadFailed(false);
      })
      .catch(() => {
        if (!cancelled) setPreloadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [revision, retryCount]);

  const term = query.trim();

  // 非空关键词走 Pagefind debouncedSearch，通过递增序号防止异步乱序覆盖。
  useEffect(() => {
    if (!term) {
      requestSeqRef.current += 1;
      return;
    }

    const seq = ++requestSeqRef.current;

    void searchPagefind(term, revision, 120)
      .then(result => {
        if (seq !== requestSeqRef.current) return;
        // 返回 null 表示被更新的输入取消，不清空当前列表也不误报为空。
        if (result === null) return;
        setPreloadFailed(false);
        setSearchState({ term, revision, retryCount, status: 'done', hits: result });
      })
      .catch(() => {
        if (seq !== requestSeqRef.current) return;
        setSearchState({ term, revision, retryCount, status: 'error', hits: [] });
      });
  }, [term, revision, retryCount]);

  const isCurrentResult =
    searchState !== null &&
    searchState.term === term &&
    searchState.revision === revision &&
    searchState.retryCount === retryCount;

  const searching = Boolean(term) && !isCurrentResult;
  const loadFailed = Boolean(term) && (
    (isCurrentResult && searchState.status === 'error') ||
    (!isCurrentResult && preloadFailed)
  );

  const displayItems: DisplayResult[] = useMemo(() => {
    if (!term) return defaultItems;
    if (isCurrentResult) return searchState.hits;
    // 防抖查询期间保留上一次有效命中结果，避免敲字高频闪空。
    if (!preloadFailed && searchState?.status === 'done') return searchState.hits;
    return [];
  }, [term, defaultItems, isCurrentResult, preloadFailed, searchState]);

  // 派生当前有效选中项，避免结果集合变化时在 effect 中同步触发额外渲染。
  const activeSelectedValue = useMemo(() => {
    if (selectedValue && displayItems.some(item => item.href === selectedValue)) {
      return selectedValue;
    }
    return displayItems[0]?.href ?? '';
  }, [selectedValue, displayItems]);

  const closeDialog = useCallback(() => {
    requestSeqRef.current += 1;
    onClose();
  }, [onClose]);

  const navigateTo = useCallback(
    (href: string) => {
      clearNavReturnSection();
      closeDialog();
      router.push(href);
    },
    [closeDialog, router],
  );

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        closeDialog();
      }
    },
    [closeDialog],
  );

  const handleRetry = useCallback(() => {
    setPreloadFailed(false);
    setRetryCount(count => count + 1);
    inputRef.current?.focus();
  }, []);

  // Safari / macOS 中文输入法（IME）防护：组合态及刚结束同帧严禁触发选中跳转或关闭弹层。
  const handleInputKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      const isImeKey =
        composingRef.current ||
        justComposedRef.current ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229;
      const isConfirmOrCancel =
        event.key === 'Enter' ||
        event.key === 'Escape' ||
        event.code === 'Enter' ||
        event.code === 'Escape';
      if (isImeKey && isConfirmOrCancel) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    [],
  );

  const showError = loadFailed;
  const statusText = showError
    ? labels.loadFailed
    : searching
      ? labels.loading
      : displayItems.length === 0
        ? labels.noResults
        : `${displayItems.length} results`;

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent
        id={dialogId}
        className="top-[min(11vh,5.5rem)] translate-y-0 max-w-[640px] gap-0 overflow-hidden rounded-2xl border-border/90 p-0 narrow:top-3 narrow:w-[calc(100%-1.5rem)]"
        onOpenAutoFocus={event => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          returnFocusRef.current?.focus();
        }}
        onEscapeKeyDown={event => {
          if (
            composingRef.current ||
            justComposedRef.current ||
            event.isComposing ||
            event.keyCode === 229
          ) {
            event.preventDefault();
          }
        }}
      >
        <DialogTitle className="sr-only">{labels.searchPosts}</DialogTitle>
        <DialogDescription className="sr-only">{labels.hint}</DialogDescription>

        <Command
          shouldFilter={false}
          loop
          value={activeSelectedValue}
          onValueChange={setSelectedValue}
        >
          <CommandInput
            ref={inputRef}
            data-slot="search-field"
            value={query}
            onValueChange={setQuery}
            placeholder={labels.placeholder}
            aria-label={labels.searchPosts}
            autoComplete="off"
            onCompositionStart={() => {
              composingRef.current = true;
              justComposedRef.current = false;
              if (composeTimerRef.current !== null) {
                window.clearTimeout(composeTimerRef.current);
                composeTimerRef.current = null;
              }
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              justComposedRef.current = true;
              if (composeTimerRef.current !== null) {
                window.clearTimeout(composeTimerRef.current);
              }
              composeTimerRef.current = window.setTimeout(() => {
                justComposedRef.current = false;
                composeTimerRef.current = null;
              }, 0);
            }}
            onKeyDownCapture={handleInputKeyDownCapture}
            trailing={
              <div className="flex shrink-0 items-center gap-1">
                {query && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    title="Clear search"
                    className="h-7 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={() => {
                      setQuery('');
                      inputRef.current?.focus();
                    }}
                  >
                    {labels.clear}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
                  title={labels.close}
                  aria-label={labels.close}
                  onClick={closeDialog}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>
            }
          />

          <p className="sr-only" role="status" aria-atomic="true">
            {statusText}
          </p>

          <CommandList aria-busy={searching}>
            {showError ? (
              <div className="flex flex-col items-center gap-3 px-4 py-8 text-center text-sm text-muted-foreground">
                <p className="m-0">{labels.loadFailed}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-slot="search-retry"
                  onClick={handleRetry}
                >
                  {labels.retry}
                </Button>
              </div>
            ) : displayItems.length === 0 ? (
              <CommandEmpty>
                {searching ? labels.loading : labels.noResults}
              </CommandEmpty>
            ) : (
              <CommandGroup>
                {displayItems.map(item => (
                  <CommandItem
                    key={item.href}
                    value={item.href}
                    data-slot="search-result"
                    data-href={item.href}
                    onSelect={() => navigateTo(item.href)}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <strong className="font-serif text-[1rem] font-semibold leading-snug text-foreground transition-colors duration-150 group-data-[selected=true]:text-primary-hover wrap-anywhere">
                        {item.title}
                      </strong>
                      <ArrowUpRight
                        className="mt-0.5 size-4 shrink-0 text-primary-hover opacity-0 transition-[opacity,transform] duration-150 ease-[var(--ease-standard)] group-data-[selected=true]:translate-x-0.5 group-data-[selected=true]:-translate-y-0.5 group-data-[selected=true]:opacity-100 motion-reduce:transform-none"
                        aria-hidden="true"
                      />
                    </div>
                    {item.excerptSegments && item.excerptSegments.length > 0 ? (
                      <p className="m-0 line-clamp-2 text-[0.82rem] leading-[1.58] text-muted-foreground wrap-anywhere">
                        {item.excerptSegments.map((segment, index) =>
                          segment.highlighted ? (
                            <mark
                              key={index}
                              className="rounded-sm bg-selection px-1 py-0.5 font-medium text-foreground"
                            >
                              {segment.text}
                            </mark>
                          ) : (
                            <span key={index}>{segment.text}</span>
                          ),
                        )}
                      </p>
                    ) : item.description ? (
                      <p className="m-0 line-clamp-2 text-[0.82rem] leading-[1.58] text-muted-foreground wrap-anywhere">
                        {item.description}
                      </p>
                    ) : null}
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <Badge
                        variant="secondary"
                        className="border-transparent bg-primary/[0.08] px-2 py-0.5 text-[0.72rem] font-medium leading-none text-primary-hover dark:bg-primary/[0.14]"
                      >
                        {labels.sectionLabels[item.section]}
                      </Badge>
                      {item.date && (
                        <span className="inline-flex items-center gap-1 leading-none">
                          <Calendar className="size-3 shrink-0" aria-hidden="true" />
                          {item.date}
                        </span>
                      )}
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
