export const themeColors = { light: '#ffffff', dark: '#121212' } as const;
export type Theme = keyof typeof themeColors;
export const themeSettings = { colors: themeColors, key: 'theme', query: '(prefers-color-scheme: dark)' } as const;

// 同一函数用于首屏同步脚本和水合后的更新。所有配置均由参数传入，不能引用模块内的其他运行时变量。
export function syncTheme(settings: typeof themeSettings, preference?: Theme | null): Theme | null {
  if (preference === undefined) {
    preference = null;
    try {
      const value = window.localStorage.getItem(settings.key);
      if (value === 'light' || value === 'dark') preference = value;
      else if (value !== null) window.localStorage.removeItem(settings.key);
    } catch {
      // 隐私模式可能连读取都拒绝，首次访问时仍能跟随系统。
    }
  }

  const theme = preference ?? (window.matchMedia(settings.query).matches ? 'dark' : 'light');
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = settings.colors[theme];
  return preference;
}

export function themeScript() {
  return '(' + syncTheme.toString() + ')(' + JSON.stringify(themeSettings) + ');';
}
