'use client';

import { Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTheme } from '@/providers/ThemeProvider';

export default function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const isLightTheme = theme === 'light';

  if (!theme) {
    return (
      <div
        className="size-7 shrink-0 compact:size-11"
        aria-hidden="true"
      />
    );
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-slot="theme-toggle"
      onClick={event => {
        // 键盘激活没有指针坐标，从按钮中心展开。
        if (event.detail === 0) {
          const rect = event.currentTarget.getBoundingClientRect();
          toggleTheme({
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          });
        } else {
          toggleTheme({ x: event.clientX, y: event.clientY });
        }
      }}
      className="size-7 rounded-full p-1 compact:size-11"
      title={isLightTheme ? 'Switch to dark mode' : 'Switch to light mode'}
      aria-label="Dark mode"
      aria-pressed={theme === 'dark'}
    >
      {isLightTheme ? (
        <Moon className="size-5" aria-hidden="true" />
      ) : (
        <Sun className="size-5" aria-hidden="true" />
      )}
    </Button>
  );
}
