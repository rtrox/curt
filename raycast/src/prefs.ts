import { LaunchType, LocalStorage, launchCommand } from "@raycast/api";
import { listDomains } from "./api";

/**
 * Optional settings, edited with the Settings command. Raycast preferences
 * hold only what setup must ask for (address and token), because an
 * extension cannot write its own preferences.
 */
export type Settings = {
  /** Empty means the server's first domain. */
  defaultDomain: string;
  afterShorten: "copy" | "paste";
};

const KEY = "settings";
export const DEFAULTS: Settings = { defaultDomain: "", afterShorten: "copy" };

export async function loadSettings(): Promise<Settings> {
  const raw = await LocalStorage.getItem<string>(KEY);
  if (!raw) return DEFAULTS;
  try {
    const saved = JSON.parse(raw) as Partial<Settings>;
    return {
      defaultDomain: typeof saved.defaultDomain === "string" ? saved.defaultDomain : DEFAULTS.defaultDomain,
      afterShorten: saved.afterShorten === "paste" ? "paste" : "copy",
    };
  } catch {
    return DEFAULTS;
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await LocalStorage.setItem(KEY, JSON.stringify(settings));
}

export function openSettings(): Promise<void> {
  return launchCommand({ name: "settings", type: LaunchType.UserInitiated });
}

/** Explains a default domain the server does not have, naming the ones it does. */
export async function unknownDomainMessage(domain: string): Promise<string> {
  const known = await listDomains().catch(() => []);
  const options = known.length ? ` It has ${known.join(", ")}.` : "";
  return `${domain} is not one of this server's short domains.${options} Choose another in Settings.`;
}
