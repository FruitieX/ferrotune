/**
 * Dispatched on `window` when the app recovers connectivity after an offline
 * window, so session-dependent hooks (auth, session ownership, audio, Cast)
 * re-validate their state.
 */
export const appResumeEvent = "ferrotune:app-resume";
