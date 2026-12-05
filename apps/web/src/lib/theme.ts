export type Theme = "dark" | "light";

export const THEME_STORAGE_KEY = "lemondba.theme";

function isTheme(value: unknown): value is Theme {
  return value === "dark" || value === "light";
}

export function storedTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The saved choice if there is one; otherwise the operating system preference; otherwise
 * dark, which is the default theme.
 */
export function initialTheme(): Theme {
  const saved = storedTheme();
  if (saved) return saved;
  if (typeof window.matchMedia === "function") {
    if (window.matchMedia("(prefers-color-scheme: light)").matches) return "light";
  }
  return "dark";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function saveTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable (private mode); the theme still applies for this session.
  }
}
