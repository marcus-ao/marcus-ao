"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { syncTheme, themeSettings, type Theme } from '@/lib/config/theme';

type ToggleOrigin = { x: number; y: number };
type ThemeContextType = {
  theme: Theme | null;
  toggleTheme: (origin?: ToggleOrigin) => void;
};
type ViewTransitionHandle = {
  ready?: Promise<unknown>;
  finished?: Promise<unknown>;
};
type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void) => ViewTransitionHandle | void;
};

/** 仅将浏览器因新过渡抢占而产生的预期 AbortError 视为正常中断，不吞掉其他真实异常。 */
function isExpectedTransitionAbort(error: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError')
    || (error instanceof Error && error.name === 'AbortError')
  );
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

function readTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function subscribeTheme(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = useSyncExternalStore(subscribeTheme, readTheme, () => null);
  const preference = useRef<Theme | null>(null);
  const transitionTokenRef = useRef(0);

  useEffect(() => {
    const media = window.matchMedia(themeSettings.query);
    const refresh = () => { preference.current = syncTheme(themeSettings); };
    const followSystem = () => {
      if (preference.current === null) syncTheme(themeSettings, null);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== themeSettings.key && event.key !== null) return;
      try {
        if (event.storageArea !== window.localStorage) return;
      } catch {
        // 存储不可用时保留当前页面上的手动选择。
        return;
      }
      refresh();
    };
    refresh();
    media.addEventListener('change', followSystem);
    window.addEventListener('storage', onStorage);
    return () => {
      media.removeEventListener('change', followSystem);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const toggleTheme = useCallback((origin?: ToggleOrigin) => {
    const applyNext = () => {
      const next = readTheme() === 'light' ? 'dark' : 'light';
      preference.current = next;
      syncTheme(themeSettings, next);
      try {
        window.localStorage.setItem(themeSettings.key, next);
      } catch {
        // 写入受限时仍在本页生效，刷新后重新读取可用偏好。
      }
    };

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const startViewTransition = (document as DocumentWithViewTransition).startViewTransition;

    if (typeof startViewTransition !== 'function' || prefersReducedMotion) {
      applyNext();
      return;
    }

    const root = document.documentElement;
    const x = origin?.x ?? window.innerWidth;
    const y = origin?.y ?? 0;
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );
    const token = ++transitionTokenRef.current;
    root.style.setProperty('--vt-x', `${x}px`);
    root.style.setProperty('--vt-y', `${y}px`);
    root.style.setProperty('--vt-r', `${endRadius}px`);
    root.setAttribute('data-theme-transition', '');

    try {
      const transition = startViewTransition.call(document, applyNext);
      const ready = transition && typeof transition === 'object' ? transition.ready : undefined;
      if (ready && typeof ready.catch === 'function') {
        void ready.catch(error => {
          if (!isExpectedTransitionAbort(error)) throw error;
        });
      }
      const finished = transition && typeof transition === 'object' ? transition.finished : undefined;
      if (finished && typeof finished.catch === 'function') {
        void finished
          .catch(error => {
            if (!isExpectedTransitionAbort(error)) throw error;
          })
          .finally(() => {
            if (transitionTokenRef.current === token) {
              root.removeAttribute('data-theme-transition');
            }
          });
      } else if (transitionTokenRef.current === token) {
        root.removeAttribute('data-theme-transition');
      }
    } catch {
      if (transitionTokenRef.current === token) {
        root.removeAttribute('data-theme-transition');
      }
      applyNext();
    }
  }, []);

  const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
