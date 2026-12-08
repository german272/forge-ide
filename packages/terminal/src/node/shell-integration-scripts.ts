/**
 * Forge shell integration scripts (kept as strings: tsc does not copy other files to lib/). The backend
 * writes them to `<config dir>/shell-integration/<hash>/` (see shell-integration.ts).
 *
 * Every script emits the same sequences:
 * - `OSC 133;A` before each prompt and `OSC 133;B` at the end of the prompt (input starts),
 * - `OSC 633;E;<escaped command line>` + `OSC 133;C` right before a command runs,
 * - `OSC 133;D;<exit code>` when it finished (only if a command ran: not after an empty Enter),
 * - `OSC 7;file://<host><cwd>` before each prompt.
 * Escaping of the command line: `\` → `\\`, `;` → `\x3b`, LF / CR / ESC / BEL → `\x0a` / `\x0d` / `\x1b` / `\x07`.
 *
 * The user's own startup files are sourced first and unchanged; the hooks are installed last so that
 * frameworks (oh-my-zsh, powerlevel10k, starship…) keep working.
 */

/**
 * zsh: started with `ZDOTDIR=<our dir>`; FORGE_USER_ZDOTDIR carries the user's ZDOTDIR (if there was one).
 * Each of our dot files sources the user's file of the same name with ZDOTDIR set to the user's
 * directory, then switches back so zsh keeps reading our files. After the last file ZDOTDIR is restored
 * (or unset) so that the user and the child shells see their own value.
 */
export const ZSH_ENV = `# Forge shell integration (zsh): .zshenv
__forge_zdotdir="$ZDOTDIR"
if [[ -n "\${FORGE_USER_ZDOTDIR+x}" ]]; then
    __forge_user_zdotdir="$FORGE_USER_ZDOTDIR"
    __forge_explicit_zdotdir=1
else
    __forge_user_zdotdir="$HOME"
    __forge_explicit_zdotdir=
fi
unset FORGE_USER_ZDOTDIR

__forge_restore_zdotdir() {
    if [[ -n "$__forge_explicit_zdotdir" || "$__forge_user_zdotdir" != "$HOME" ]]; then
        export ZDOTDIR="$__forge_user_zdotdir"
    else
        unset ZDOTDIR
    fi
    unset __forge_explicit_zdotdir
    builtin unfunction __forge_restore_zdotdir __forge_source_user 2>/dev/null
}

# Sources the user's dot file $1 with ZDOTDIR pointing to the user's directory, then switches back.
__forge_source_user() {
    ZDOTDIR="$__forge_user_zdotdir"
    if [[ -f "$ZDOTDIR/$1" ]]; then
        builtin source "$ZDOTDIR/$1"
    fi
    # The user's file may move ZDOTDIR (e.g. export ZDOTDIR=~/.config/zsh in ~/.zshenv).
    __forge_user_zdotdir="\${ZDOTDIR:-$HOME}"
    ZDOTDIR="$__forge_zdotdir"
}

__forge_source_user .zshenv

if [[ ! -o interactive ]]; then
    __forge_restore_zdotdir
fi
`;

export const ZSH_PROFILE = `# Forge shell integration (zsh): .zprofile
__forge_source_user .zprofile
`;

export const ZSH_RC = `# Forge shell integration (zsh): .zshrc
# /etc/zshrc on macOS puts the history next to ZDOTDIR, which is our directory now.
if [[ "$HISTFILE" == "$__forge_zdotdir/.zsh_history" ]]; then
    HISTFILE="$__forge_user_zdotdir/.zsh_history"
fi
__forge_source_user .zshrc
if [[ "$HISTFILE" == "$__forge_zdotdir/.zsh_history" ]]; then
    HISTFILE="$__forge_user_zdotdir/.zsh_history"
fi
if [[ ! -o login ]]; then
    builtin source "$__forge_zdotdir/forge-integration.zsh"
    __forge_restore_zdotdir
fi
`;

export const ZSH_LOGIN = `# Forge shell integration (zsh): .zlogin
__forge_source_user .zlogin
builtin source "$__forge_zdotdir/forge-integration.zsh"
__forge_restore_zdotdir
`;

export const ZSH_INTEGRATION = `# Forge shell integration (zsh): hooks
if [[ -n "\${__forge_integration_installed-}" ]]; then
    return
fi
typeset -g __forge_integration_installed=1
typeset -g __forge_in_command=
typeset -g __forge_reply=

__forge_escape() {
    builtin emulate -L zsh
    local s=$1
    s=\${s//\\\\/\\\\\\\\}
    s=\${s//;/\\\\x3b}
    s=\${s//$'\\n'/\\\\x0a}
    s=\${s//$'\\r'/\\\\x0d}
    s=\${s//$'\\e'/\\\\x1b}
    s=\${s//$'\\a'/\\\\x07}
    __forge_reply=$s
}

# First precmd hook: the exit code of the command.
__forge_precmd_status() {
    local ret=$?
    if [[ -n "$__forge_in_command" ]]; then
        builtin printf '\\e]133;D;%s\\a' "$ret"
        __forge_in_command=
    fi
    return $ret
}

# Last precmd hook: cwd, prompt start, prompt end mark appended to the prompt the theme has built.
__forge_precmd_prompt() {
    local ret=$?
    builtin printf '\\e]7;file://%s%s\\a' "$HOST" "\${PWD//\\%/%25}"
    builtin printf '\\e]133;A\\a'
    if [[ -o promptpercent && "$PS1" != *'133;B'* ]]; then
        PS1="$PS1"$'%{\\e]133;B\\a%}'
    fi
    return $ret
}

__forge_preexec() {
    __forge_escape "$1"
    builtin printf '\\e]633;E;%s\\a\\e]133;C\\a' "$__forge_reply"
    __forge_in_command=1
}

precmd_functions=(__forge_precmd_status \${precmd_functions:#__forge_precmd_*} __forge_precmd_prompt)
preexec_functions=(\${preexec_functions:#__forge_preexec} __forge_preexec)
`;

/**
 * bash: started as `bash --rcfile <this> -i` (bash ignores --rcfile in login shells, so login
 * semantics are emulated with FORGE_SHELL_LOGIN=1: /etc/profile + the first of ~/.bash_profile,
 * ~/.bash_login, ~/.profile). Compatible with bash 3.2 (macOS /bin/bash).
 */
export const BASH_INTEGRATION = `# Forge shell integration (bash)
if [[ -n "\${FORGE_SHELL_LOGIN-}" ]]; then
    unset FORGE_SHELL_LOGIN
    if [[ -r /etc/profile ]]; then . /etc/profile; fi
    if [[ -r "$HOME/.bash_profile" ]]; then . "$HOME/.bash_profile"
    elif [[ -r "$HOME/.bash_login" ]]; then . "$HOME/.bash_login"
    elif [[ -r "$HOME/.profile" ]]; then . "$HOME/.profile"
    fi
else
    if [[ -r "$HOME/.bashrc" ]]; then . "$HOME/.bashrc"; fi
fi

if [[ -z "\${__forge_integration_installed-}" && $- == *i* ]]; then
__forge_integration_installed=1
__forge_in_command=
__forge_at_prompt=
__forge_reply=
__forge_history_number=

__forge_escape() {
    local s=$1
    s=\${s//\\\\/\\\\\\\\}
    s=\${s//;/\\\\x3b}
    s=\${s//$'\\n'/\\\\x0a}
    s=\${s//$'\\r'/\\\\x0d}
    s=\${s//$'\\e'/\\\\x1b}
    s=\${s//$'\\a'/\\\\x07}
    __forge_reply=$s
}

__forge_status() {
    return "$1"
}

# The user's PROMPT_COMMAND (string or array) runs inside ours, with $? of the command restored.
__forge_user_prompt_command=()
for __forge_cmd in "\${PROMPT_COMMAND[@]}"; do
    if [[ -n "$__forge_cmd" ]]; then
        __forge_user_prompt_command[\${#__forge_user_prompt_command[@]}]=$__forge_cmd
    fi
done
unset __forge_cmd

__forge_prompt_command() {
    local ret=$? cmd
    __forge_at_prompt=
    if [[ -n "$__forge_in_command" ]]; then
        builtin printf '\\033]133;D;%s\\007' "$ret"
        __forge_in_command=
    fi
    for cmd in "\${__forge_user_prompt_command[@]}"; do
        __forge_status "$ret"
        eval "$cmd"
    done
    builtin printf '\\033]7;file://%s%s\\007\\033]133;A\\007' "$HOSTNAME" "\${PWD//\\%/%25}"
    if [[ "$PS1" != *'133;B'* ]]; then
        PS1="$PS1"'\\[\\033]133;B\\007\\]'
    fi
    __forge_at_prompt=1
    __forge_status "$ret"
}

__forge_preexec() {
    if [[ -z "$__forge_at_prompt" ]]; then
        return
    fi
    case "$BASH_COMMAND" in
        __forge_prompt_command*) return ;;
    esac
    __forge_at_prompt=
    local line= entry re='^ *([0-9]+)\\*? +(.*)$'
    if [[ -o history ]]; then
        entry=$(HISTTIMEFORMAT= builtin history 1)
        # The same history entry as last time: this line was not recorded (HISTCONTROL=ignorespace…).
        if [[ $entry =~ $re && "\${BASH_REMATCH[1]}" != "$__forge_history_number" ]]; then
            __forge_history_number=\${BASH_REMATCH[1]}
            line=\${BASH_REMATCH[2]}
        fi
    fi
    if [[ -z "$line" ]]; then
        line=$BASH_COMMAND
    fi
    __forge_escape "$line"
    builtin printf '\\033]633;E;%s\\007\\033]133;C\\007' "$__forge_reply"
    __forge_in_command=1
}

# Keep an existing DEBUG trap (bash-preexec, …) running after ours.
__forge_user_debug_trap=$(trap -p DEBUG)
__forge_user_debug_trap=\${__forge_user_debug_trap#"trap -- '"}
__forge_user_debug_trap=\${__forge_user_debug_trap%"' DEBUG"}
__forge_user_debug_trap=\${__forge_user_debug_trap//"'\\\\''"/"'"}
if [[ -n "$__forge_user_debug_trap" ]]; then
    trap "__forge_preexec; $__forge_user_debug_trap" DEBUG
else
    trap '__forge_preexec' DEBUG
fi

unset PROMPT_COMMAND
PROMPT_COMMAND=__forge_prompt_command
fi
`;

/** fish: started with `-C "source <this>"` (runs after the user's config). */
export const FISH_INTEGRATION = `# Forge shell integration (fish)
if not set -q __forge_integration_installed; and status is-interactive
    set -g __forge_integration_installed 1
    set -g __forge_in_command

    function __forge_escape
        set -l out (string replace -a -- '\\\\' '\\\\\\\\' $argv[1] | string replace -a -- ';' '\\\\x3b' | string replace -a -- \\e '\\\\x1b' | string replace -a -- \\a '\\\\x07' | string replace -a -- \\r '\\\\x0d')
        string join -- '\\\\x0a' $out
    end

    function __forge_preexec --on-event fish_preexec
        printf '\\e]633;E;%s\\a\\e]133;C\\a' (__forge_escape "$argv")
        set -g __forge_in_command 1
    end

    function __forge_postexec --on-event fish_postexec
        set -l ret $status
        if test -n "$__forge_in_command"
            printf '\\e]133;D;%s\\a' $ret
            set -g __forge_in_command
        end
    end

    function __forge_prompt --on-event fish_prompt
        printf '\\e]7;file://%s%s\\a\\e]133;A\\a' $hostname (string replace -a -- '%' '%25' $PWD)
    end
end
`;
