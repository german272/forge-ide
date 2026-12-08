import { Command } from '@theia/core/lib/common/command';

/** Command ids of the search package; the keymap binds keys to the first four. */
export namespace ForgeFindCommands {
    /** Ctrl/Cmd+Shift+F. */
    export const FIND_IN_FILES = 'forge.find.inFiles';
    /** Ctrl/Cmd+Shift+R. */
    export const REPLACE_IN_FILES = 'forge.find.replaceInFiles';
    /** Ctrl+Alt+↓ (WebStorm "Next Occurrence"; macOS ⌥⌘↓). */
    export const NEXT_OCCURRENCE = 'forge.find.nextOccurrence';
    /** Ctrl+Alt+↑ (WebStorm "Previous Occurrence"; macOS ⌥⌘↑). */
    export const PREVIOUS_OCCURRENCE = 'forge.find.previousOccurrence';
    /** Find in Files with the Directory scope set to the argument (URI) — Project tree "Find in Folder…". */
    export const FIND_IN_DIRECTORY = 'forge.find.inDirectory';
}

export const FIND_IN_FILES_COMMAND: Command = { id: ForgeFindCommands.FIND_IN_FILES, label: 'Find in Files…', category: 'Find' };
export const REPLACE_IN_FILES_COMMAND: Command = { id: ForgeFindCommands.REPLACE_IN_FILES, label: 'Replace in Files…', category: 'Find' };
export const NEXT_OCCURRENCE_COMMAND: Command = { id: ForgeFindCommands.NEXT_OCCURRENCE, label: 'Next Occurrence', category: 'Find' };
export const PREVIOUS_OCCURRENCE_COMMAND: Command = { id: ForgeFindCommands.PREVIOUS_OCCURRENCE, label: 'Previous Occurrence', category: 'Find' };
export const FIND_IN_DIRECTORY_COMMAND: Command = { id: ForgeFindCommands.FIND_IN_DIRECTORY };

/** The Find tool window (Alt+3 / Cmd+3), registered after the first Open in Find Window. */
export const FIND_TOOL_WINDOW_ID = 'find';
