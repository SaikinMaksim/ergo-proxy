#!/bin/zsh -f
# Finder opens this executable in Terminal. Keep the bridge in the foreground
# so closing the Terminal window also ends its running turns.
emulate -L zsh

if [[ "$1" == --help || "$1" == -h ]]; then
  print -r -- 'Usage: Start Ergo Proxy.command [project-directory]'
  print -r -- 'Omit the directory to choose a project in Finder. WORKSPACE_DIR can supply a default.'
  exit 0
fi
if (( $# > 1 )); then
  print -u2 -r -- 'Pass one project directory. Put paths with spaces in quotes.'
  exit 2
fi

bridge="${0:A:h}/server.mjs"
if [[ ! -r "$bridge" ]]; then
  print -u2 -r -- 'Cannot find server.mjs beside this launcher. Extract the entire Ergo Proxy ZIP and open the launcher there.'
  exit 1
fi

# Terminal usually inherits the login PATH. Finder deployments may need the
# standard native Claude Code, Homebrew or Node version-manager directories.
path+=("$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin "$HOME/.volta/bin" "$HOME/.local/share/mise/shims")
typeset -U path
runtime=''
node_candidates=("${commands[node]}" /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/v*/bin/node(NOn))
for candidate in "${node_candidates[@]}"; do
  if [[ -x "$candidate" ]] && "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' >/dev/null 2>&1; then
    runtime="$candidate"
    break
  fi
done
if [[ -z "$runtime" ]]; then
  print -u2 -r -- 'Local mode needs Node.js 22 or newer. Install a supported Node.js release from https://nodejs.org/ and open Ergo Proxy again.'
  exit 1
fi
path=("${runtime:h}" "${path[@]}")

project="${1:-${WORKSPACE_DIR:-}}"
if [[ -z "$project" ]]; then
  if ! project=$(/usr/bin/osascript <<'APPLESCRIPT'
try
  return POSIX path of (choose folder with prompt "Choose the project folder for Ergo Proxy")
on error number -128
  return ""
end try
APPLESCRIPT
  ); then
    if [[ ! -t 0 ]]; then
      print -u2 -r -- 'Cannot open the folder picker. Pass a project directory or set WORKSPACE_DIR.'
      exit 1
    fi
    print -r -- 'Enter the full path of your project folder. Press Return alone to cancel.'
    IFS= read -r project || exit 1
  fi
  if [[ -z "$project" ]]; then
    print -r -- 'Launch cancelled.'
    exit 0
  fi
fi
if [[ ! -d "$project" ]]; then
  print -u2 -r -- "Project folder does not exist: $project"
  exit 1
fi

export WORKSPACE_DIR="${project:A}"
print -r -- "Project folder: $WORKSPACE_DIR"
if ! command -v "${CLAUDE_BIN:-claude}" >/dev/null 2>&1; then
  print -r -- 'The client will open. To run local turns, install Claude Code and sign in on this Mac.'
fi
exec "$runtime" "$bridge" --open-on-mac
