/**
 * Tauri platform detection and bridge utilities.
 *
 * This module provides helpers for:
 * - Detecting if we're running in a Tauri environment
 * - Conditionally importing Tauri APIs
 * - Providing fallbacks for browser environments
 */

// Cache the detection results
let _isTauri: boolean | null = null;
let _isEmbeddedServer: boolean | null = null;

/**
 * Check if we're running in a Tauri environment.
 * This checks for the presence of window.__TAURI_INTERNALS__ which
 * is injected by Tauri at runtime.
 *
 * @returns true if running in Tauri, false otherwise
 */
export function isTauri(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  if (_isTauri === null) {
    // Check for Tauri IPC internals
    _isTauri = !!window.__TAURI_INTERNALS__;
  }

  return _isTauri;
}

/**
 * Check if we're running in the Tauri desktop app.
 * The desktop app is the only Tauri target and always has the embedded server.
 *
 * @returns true if running in the Tauri desktop app
 */
export function isTauriDesktop(): boolean {
  return isTauri();
}

/**
 * Check if the embedded server is available.
 * This is true on Tauri desktop platforms.
 *
 * @returns Promise that resolves to true if embedded server is available
 */
export async function hasEmbeddedServer(): Promise<boolean> {
  if (_isEmbeddedServer !== null) {
    return _isEmbeddedServer;
  }

  if (!isTauri()) {
    _isEmbeddedServer = false;
    return false;
  }

  try {
    const { invoke } = await import("@tauri-apps/api/core");
    _isEmbeddedServer = await invoke<boolean>("is_embedded_server");
    return _isEmbeddedServer;
  } catch {
    _isEmbeddedServer = false;
    return false;
  }
}

/**
 * Get the embedded server admin password.
 * Only available on Tauri desktop platforms.
 *
 * @returns Promise that resolves to the admin password, or null if not available
 */
export async function getEmbeddedAdminPassword(): Promise<string | null> {
  if (!isTauri()) {
    return null;
  }

  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<string | null>("get_embedded_admin_password");
  } catch {
    return null;
  }
}

/**
 * Get the base URL for API requests.
 * On Tauri desktop, this returns the custom protocol URL.
 * Otherwise, returns the provided server URL or empty string for same-origin.
 *
 * @param serverUrl - Optional server URL to use
 * @returns The base URL to use for API requests
 */
export function getApiBaseUrl(serverUrl?: string): string {
  // If a server URL is explicitly provided, use it
  if (serverUrl) {
    return serverUrl;
  }

  // On Tauri desktop, use the custom protocol
  if (isTauriDesktop()) {
    // Platform-specific URL format:
    // - macOS/Linux: ferrotune://localhost
    // - Windows: http://api.localhost
    const isWindows =
      typeof navigator !== "undefined" &&
      navigator.userAgent.includes("Windows");

    return isWindows ? "http://api.localhost" : "ferrotune://localhost";
  }

  // Default: use same origin (empty string)
  return "";
}
