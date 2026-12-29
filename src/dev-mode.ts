import { GetRuntimeInfo } from "@antelopejs/interface-core/runtime";

let devMode = false;

/**
 * Tells whether the module runs under a development runtime.
 *
 * The value is cached so that synchronous handlers can read it.
 */
export function isDevMode(): boolean {
  return devMode;
}

/**
 * Overrides the cached development runtime flag.
 */
export function setDevMode(enabled: boolean): void {
  devMode = enabled;
}

/**
 * Reads the runtime information once and caches its development flag.
 */
export async function resolveDevMode(): Promise<void> {
  const runtimeInfo = await GetRuntimeInfo();
  setDevMode(runtimeInfo.dev);
}
