import { BrowserControlGroup } from "./BrowserControlGroup";
import type { SettingsPageProps } from "./types";

/** What agents may reach on this computer: the browser and the screen. */
export function PermissionsPage({ settings }: SettingsPageProps) {
  return <BrowserControlGroup settings={settings} />;
}
