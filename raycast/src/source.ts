import { BrowserExtension, Clipboard, environment, getSelectedText } from "@raycast/api";

/**
 * Returns an http(s) URL for the text, adding https:// to a bare host such as
 * example.com/page, or undefined if the text is not one URL.
 */
export function asUrl(text: string | undefined): string | undefined {
  const s = text?.trim();
  if (!s || /\s/.test(s) || s.length > 4096) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s)
    ? s
    : /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(s)
      ? `https://${s}`
      : s;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch {
    return undefined;
  }
}

/** The selected text, the clipboard, or the browser's current page, whichever is a URL first. */
export async function findUrl(): Promise<string | undefined> {
  const selected = asUrl(await attempt(getSelectedText));
  if (selected) return selected;
  const copied = asUrl(await attempt(() => Clipboard.readText()));
  if (copied) return copied;
  if (environment.canAccess(BrowserExtension)) {
    const tabs = (await attempt(() => BrowserExtension.getTabs())) ?? [];
    const active = asUrl(tabs.find((t) => t.active)?.url);
    if (active) return active;
  }
  return undefined;
}

/** "go.example/docs" for "https://go.example/docs". */
export function bare(shortUrl: string): string {
  return shortUrl.replace(/^https?:\/\//, "");
}
