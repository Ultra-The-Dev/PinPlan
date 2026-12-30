"use client";
// The company's install steps (Settings › Install progress): "full" or "wired" (no testing). See installProgress.ts.
import { installModeOf, type InstallMode } from "@/lib/installProgress";
import { useEditor } from "@/lib/store";

/** Read once (event handlers, helpers). */
export const installMode = (): InstallMode => installModeOf(useEditor.getState().settings);
/** For components: re-renders when the setting changes. */
export const useInstallMode = (): InstallMode => useEditor((s) => installModeOf(s.settings));
