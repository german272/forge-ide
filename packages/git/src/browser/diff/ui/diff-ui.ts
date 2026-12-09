import '../../../../src/browser/diff/style/diff.css';
import { interfaces } from '@theia/core/shared/inversify';
import { PreferenceScope } from '@theia/core/lib/common/preferences';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import { MonacoDiffEditor } from '@theia/monaco/lib/browser/monaco-diff-editor';
import {
    DIFF_COLLAPSE_UNCHANGED_PREFERENCE, DIFF_IGNORE_WHITESPACE_PREFERENCE, DIFF_SIDE_BY_SIDE_PREFERENCE
} from '../../../common/git-preferences.js';
import { CommitSelection, GitOpenDiffArgs, GitRepositories } from '../../git-frontend-api.js';
import type { DiffUi, DiffUiHooks } from '../diff-api.js';
import { DiffLook } from './diff-look.js';
import { DiffSession, DiffSessionServices, DiffViewState } from './diff-session.js';

const PREFERENCE_OF: Record<keyof DiffViewState, string> = {
    sideBySide: DIFF_SIDE_BY_SIDE_PREFERENCE,
    ignoreWhitespace: DIFF_IGNORE_WHITESPACE_PREFERENCE,
    collapseUnchanged: DIFF_COLLAPSE_UNCHANGED_PREFERENCE
};

const DEFAULT_STATE: DiffViewState = { sideBySide: true, ignoreWhitespace: false, collapseUnchanged: true };

/** Loaded with a dynamic import on the first Forge diff editor. */
export function createDiffUi(container: interfaces.Container, hooks: DiffUiHooks): DiffUi {
    return new DiffUiImpl(container, hooks);
}

class DiffUiImpl implements DiffUi {

    protected readonly sessions = new Map<EditorWidget, DiffSession>();
    protected readonly looks = new Map<EditorWidget, DiffLook>();
    protected readonly preferences: PreferenceService;
    protected readonly services: DiffSessionServices;
    protected viewState: DiffViewState;

    constructor(container: interfaces.Container, hooks: DiffUiHooks) {
        this.preferences = container.get<PreferenceService>(PreferenceService);
        this.viewState = this.readState();
        this.services = {
            repositories: container.get<GitRepositories>(GitRepositories),
            commitSelection: container.isBound(CommitSelection) ? container.get<CommitSelection>(CommitSelection) : undefined,
            hooks,
            state: () => this.viewState,
            updateState: change => this.updateState(change)
        };
        this.preferences.onPreferenceChanged(event => {
            if (Object.values(PREFERENCE_OF).includes(event.preferenceName)) {
                this.setState(this.readState());
            }
        });
    }

    attach(widget: EditorWidget, args: GitOpenDiffArgs): void {
        const existing = this.sessions.get(widget);
        if (existing) {
            existing.update(args);
            return;
        }
        if (!(widget.editor instanceof MonacoDiffEditor) || widget.isDisposed) {
            return;
        }
        const session = new DiffSession(widget, widget.editor, args, this.services);
        this.sessions.set(widget, session);
        widget.disposed.connect(() => {
            this.sessions.delete(widget);
            session.dispose();
        });
    }

    isAttached(widget: EditorWidget): boolean {
        return this.sessions.has(widget);
    }

    attachLook(widget: EditorWidget): void {
        const editor = widget.editor;
        if (this.sessions.has(widget) || this.looks.has(widget) || !(editor instanceof MonacoDiffEditor) || widget.isDisposed) {
            return;
        }
        const look = new DiffLook(widget.node, editor.diffEditor);
        // Theia re-applies the diffEditor.* preferences when the language changes.
        const languageListener = editor.onLanguageChanged(() => look.applyOptions());
        this.looks.set(widget, look);
        widget.disposed.connect(() => {
            this.looks.delete(widget);
            languageListener.dispose();
            look.dispose();
        });
    }

    navigate(widget: EditorWidget, direction: 1 | -1): void {
        this.sessions.get(widget)?.navigate(direction);
    }

    protected readState(): DiffViewState {
        const read = (key: keyof DiffViewState) => this.preferences.get<boolean>(PREFERENCE_OF[key], DEFAULT_STATE[key]);
        return { sideBySide: read('sideBySide'), ignoreWhitespace: read('ignoreWhitespace'), collapseUnchanged: read('collapseUnchanged') };
    }

    protected updateState(change: Partial<DiffViewState>): void {
        this.setState({ ...this.viewState, ...change });
        for (const key of Object.keys(change) as (keyof DiffViewState)[]) {
            const value = change[key];
            if (value !== undefined && value !== this.preferences.get<boolean>(PREFERENCE_OF[key], DEFAULT_STATE[key])) {
                this.preferences.set(PREFERENCE_OF[key], value, PreferenceScope.User).catch(error =>
                    console.warn('Forge: could not remember the diff option', PREFERENCE_OF[key], error));
            }
        }
    }

    protected setState(state: DiffViewState): void {
        const current = this.viewState;
        if (current.sideBySide === state.sideBySide && current.ignoreWhitespace === state.ignoreWhitespace
            && current.collapseUnchanged === state.collapseUnchanged) {
            return;
        }
        this.viewState = state;
        this.sessions.forEach(session => session.applyState());
    }
}
