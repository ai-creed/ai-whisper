export const LIMIT_HALT_RESUME_MESSAGE = "The previous attempt stopped because of a provider usage limit, not because of the work. The limit has reset. Continue.";

/**
 * How long after a limit sighting or a resume a halt still counts as caused by the limit, and how long
 * a mount's handback capture stays held after a resume when the agent shows no output of its own.
 */
export const LIMIT_HALT_WINDOW_MS = 30 * 60_000;
