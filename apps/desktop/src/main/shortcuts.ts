import { globalShortcut } from "electron";
import { isValidAccelerator, SHORTCUT_ACTIONS, type ShortcutAction, type ShortcutReport } from "@swiftcue/shared";

/**
 * Registers the global shortcuts, replacing any registered before.
 * Reports each one: registered, off, invalid, used twice, or held by another app.
 */
export function registerShortcuts(
  shortcuts: Record<ShortcutAction, string>,
  handlers: Record<ShortcutAction, () => void>,
): ShortcutReport {
  globalShortcut.unregisterAll();
  const report = {} as ShortcutReport;
  const seen = new Set<string>();
  for (const { action } of SHORTCUT_ACTIONS) {
    const accelerator = shortcuts[action] ?? "";
    if (!accelerator) {
      report[action] = "off";
      continue;
    }
    if (!isValidAccelerator(accelerator)) {
      report[action] = "invalid";
      continue;
    }
    const key = accelerator.toLowerCase().split("+").sort().join("+");
    if (seen.has(key)) {
      report[action] = "duplicate";
      continue;
    }
    seen.add(key);
    try {
      report[action] = globalShortcut.register(accelerator, handlers[action]) ? "ok" : "taken";
    } catch {
      report[action] = "invalid";
    }
  }
  return report;
}

export function unregisterShortcuts() {
  globalShortcut.unregisterAll();
}
