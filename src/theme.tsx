import {useRef, useState, type MouseEvent} from 'react';
import {flushSync} from 'react-dom';
import {Moon, Sun} from 'lucide-react';

type Theme = 'light' | 'dark';
const storageKey = 'toycreator-theme';

export function initializeTheme() {
  try {
    document.documentElement.dataset.theme = localStorage.getItem(storageKey) === 'dark' ? 'dark' : 'light';
  } catch {
    document.documentElement.dataset.theme = 'light';
  }
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const running = useRef(false);

  function toggleTheme(event: MouseEvent<HTMLButtonElement>) {
    if (running.current) return;
    const next = theme === 'dark' ? 'light' : 'dark';
    const root = document.documentElement;
    const apply = () => {
      root.dataset.theme = next;
      flushSync(() => setTheme(next));
      try { localStorage.setItem(storageKey, next); } catch { /* Keep the theme for this session. */ }
    };
    if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      apply();
      return;
    }

    const button = event.currentTarget.getBoundingClientRect();
    const x = event.detail ? event.clientX : button.left + button.width / 2;
    const y = event.detail ? event.clientY : button.top + button.height / 2;
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const properties = {'--theme-x': x, '--theme-y': y, '--theme-radius': radius + 62};
    for (const [name, value] of Object.entries(properties)) root.style.setProperty(name, value + 'px');
    root.classList.add('theme-revealing');
    running.current = true;

    const cleanup = () => {
      root.classList.remove('theme-revealing');
      for (const name of Object.keys(properties)) root.style.removeProperty(name);
      running.current = false;
    };
    try {
      const transition = document.startViewTransition(apply);
      void transition.finished.then(cleanup, cleanup);
    } catch {
      cleanup();
      apply();
    }
  }

  return {theme, toggleTheme};
}

export function ThemeToggle({theme, onToggle}: {theme: Theme; onToggle: (event: MouseEvent<HTMLButtonElement>) => void}) {
  const Icon = theme === 'dark' ? Sun : Moon;
  return <button className="icon-button tool-tip theme-toggle" type="button"
    aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'} onClick={onToggle}>
    <Icon size={17} aria-hidden="true"/>
  </button>;
}
