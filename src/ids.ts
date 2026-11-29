/**
 * Stable identifiers for the plugin. Single source of truth so the TUI,
 * tests, and docs agree on the emitted command identifier.
 */

/** Plugin id (matches the package name). */
export const PLUGIN_ID = "opencode-openai-use";

/** Slash command name emitted to the keymap: the command is `/openai-use`. */
export const COMMAND_NAME = "openai-use";

/** Full command as shown to users. */
export const COMMAND = `/${COMMAND_NAME}`;
