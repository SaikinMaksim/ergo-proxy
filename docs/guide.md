# Ergo Proxy operator guide

Ergo Proxy is a self-hosted browser client for Claude Code. Choose a repository, start a conversation or resume a terminal session, authorize tools, and annotate the resulting Git diff. The served app opens a fresh conversation on first use. The standalone preview opens an example with a patch you can review immediately.

## Open on a MacBook

Unzip the macOS download, move **Ergo Proxy.app** to Applications if desired, and double-click it in Finder. The launcher supports Apple silicon and Intel Macs running macOS 11 or later.

- **Open server** opens the **Server address** in your default browser. Use this when Ergo Proxy and Claude Code already run on your server. An existing SSH tunnel can use `http://127.0.0.1:4173`. Enter a bridge token in the browser's **Connection settings** if the server requests one. This mode needs only the app and a browser on the Mac.
- **Start on this Mac** opens Terminal and lets you choose the project folder. Use Node.js 22 or newer and an authenticated Claude Code CLI on the Mac for local turns. Git enables repository review. Keep Terminal open while working and press **Control-C** there to stop the bridge.
- **Open offline preview** opens the bundled example in a modern browser. You can try the conversation and diff review before connecting a server or installing Node.js on the Mac.

The source ZIP also includes **Start Ergo Proxy.command** for local mode. From a terminal, supply a project directory explicitly:

```sh
./"Start Ergo Proxy.command" "/path/to/your/project"
```

To rebuild the Mac application from the source ZIP, run `npm run preview:build` and `scripts/build-macos.sh` on macOS with the Apple Command Line Tools installed.

## Run on your server

Use Node.js 22 or newer, Git, and an authenticated Claude Code installation. Use the same OS account and environment you use for Claude Code. The server and browser client have no npm dependencies.

From the extracted Ergo Proxy directory:

```sh
claude --version
WORKSPACE_DIR=/absolute/path/to/your/repository npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173) on the same machine. For a remote machine, leave Ergo Proxy running and forward the port from your laptop:

```sh
ssh -N -L 4173:127.0.0.1:4173 user@your-server
```

Then open the same localhost address on your laptop. Start **New session** and ask a question about the repository. **CLI connected** means the bridge can execute the configured binary. Claude checks its account credentials on the first turn.

| Environment variable | Purpose | Default |
| --- | --- | --- |
| `WORKSPACE_DIR` | Working directory for Claude Code and Git | Directory where you start Ergo Proxy |
| `ERGO_PROXY_WORKSPACES` | Optional JSON object mapping extra project IDs to absolute directories | No extra projects |
| `CLAUDE_BIN` | Executable name or absolute path to the Claude Code binary | `claude` |
| `PORT` | HTTP port | `4173` |
| `HOST` | Bind address | `127.0.0.1` |
| `BRIDGE_TOKEN` | Shared secret for API requests | Optional for loopback, required for other bind addresses |

For a domain, terminate HTTPS at a reverse proxy, preserve the original Host header, turn off response buffering, and set a random `BRIDGE_TOKEN` on the bridge. Enter that token in **Connection settings**. The browser keeps it in session storage. The Claude login or model API key stays on the server. Anyone with bridge access can act as the configured OS account. The bridge is intended for a single operator. Each configured repository accepts one active turn at a time. Every user with the bridge token can access all configured projects.

To make two repositories available through the project picker, start the bridge with the default repository and an additional one. Replace the paths with directories on your server.

```sh
WORKSPACE_DIR=/srv/projects/web \
ERGO_PROXY_WORKSPACES='{"api":"/srv/projects/api"}' \
npm start
```

Existing deployments can keep using the previous `RELAY_WORKSPACES` setting and `X-Relay-Workspace` request header. Browser sessions, review notes and preferences migrate on the same origin.

Open the project picker at the top of the sidebar to switch. Each project has its own Claude working directory, sessions, Git changes, and approval requests. To work on two branches of one repository at the same time, register their separate Git worktree directories here. The branch button in the composer switches between configured checkouts of the same repository. The browser sends the configured project ID on API requests.

## Use the workspace

- **Conversation** displays streamed text, code blocks and tool activity. The browser adds the names and decoded contents of small UTF-8 attachments directly to the prompt (up to 48,000 bytes in total). To read or create other formats such as PDF or XLSX in the server checkout, Claude Code uses the tools installed on the server and the session’s permissions. Enter sends and Shift+Enter inserts a newline. Text drafts are saved per session. Unsent file attachments are held in memory. Use **Jump to latest** to return to the newest response after scrolling up.
- Choose **Edit and resend** on an older failed turn to revise a copy of the message and attachments. Sending or canceling returns you to the draft you were writing.
- Type `/` in the composer for **/plan**, **/model**, **/diff**, **/new**, or **/resume**. Use the up and down arrows and Enter to choose. **⌘K** on macOS and **Ctrl+K** elsewhere open the quick switcher for sessions and commands.
- The transcript interleaves Claude's replies with expandable tool calls. Bash cards show the command and its returned output, including failure and truncation states. Edit cards show the changed lines. Navigating away and back retains your scroll position and expanded cards.
- Tool details load when you expand a card. Scroll up to pause following during a reply. New approvals are announced in the current view, including an open dialog. Activate **Review request** to move focus to the decision.
- The composer keeps project and branch controls alongside the follow-up message. Choose **Pull request** to inspect the branch on GitHub. Ergo Proxy uses the server's signed-in `gh` installation to read PR details and checks on demand. **Compare on GitHub** opens the normal review and creation flow for a published branch. A local checkout with no GitHub remote still supports Git diff review.
- Use the inspector button at the top right for session details. Drag the divider or focus it and use the arrow keys to resize. On phones the sidebar starts collapsed.
- **Permission mode** selects the CLI policy for the next turn. When the CLI requests authorization, inspect the tool name and full proposed input, then choose **Allow once** or **Deny**. During diff review, **Review request** takes you directly to the outstanding decision, including on a phone. After the decision or expiry, use **Back to changes** to return to the file, diff side and line you were reviewing.
- **Queue follow-up** is available during a running turn. The server confirms when the instruction is queued. Use **Take back** to edit it. If you have started another draft, you can append the recalled instruction and its files or keep it queued. After Claude receives an instruction it stays in the transcript. Follow-ups run in the same Claude session with the original model and permission mode.
- **Terminal** opens the captured Bash command and output for this session. Minimize it to a preview in the details rail, or hide the rail to float it above the conversation. **Restore** returns to the same output.
- **Stop response** interrupts the active CLI process. Edits already written to the working tree remain available for review. Switching Ergo Proxy views keeps the turn running. Closing or refreshing the browser interrupts that turn.
- If Claude reports token counts, the composer shows the latest report. Expand it to see the individual counts. A usage-limit notice includes the reset time when the CLI supplies one.
- **Changes** shows the current server working tree, including staged, unstaged and untracked files. Changes can come from any process working in the repository. Select a filename to inspect its patch. The bridge caps previews at 60 files and 32 Ki characters per patch. **Copy patch** copies complete UTF-8 patches. If the patch contains Latin‑1 or binary bytes, or exceeds the preview limit, Changes explains why text export is unavailable.
- In **Changes**, switch between unified and side-by-side patches. Narrow windows use unified view. Select a line number on either side to open an inline review editor. You can also select a source excerpt first. Saved notes stay directly below the relevant line. **Add to conversation** places the selected notes and their file and line references in your current draft. You can edit the text before sending. If it would exceed the 55,000-character limit, both the note and draft stay available. Changes shows how much to remove.
- Diffs with more than 600 unified patch rows open in ranges of 120 rows in the selected layout. Choose a range above the patch, or use **Show line** on a staged note to return to its range. **Copy patch** copies the entire exportable patch across all ranges.
- **All sessions → Resume from server** lists saved Claude Code conversations in the selected project. Open one to read and continue it. Ergo Proxy imports up to 200 recent visible messages, bounded by 240,000 text characters. Large histories can show a shorter excerpt. Claude resumes using the original server session ID. **Enter session ID** is also available.
- **Search** finds session titles and conversation text in this browser profile. Use the **…** beside the session title to pin, rename, archive, restore, export, or continue in the official Claude Code interface. Archive affects the browser list. Session export downloads JSON with the conversation and its submitted text attachments.
- **Appearance** supports Light, Dark and Match system. Theme settings and pins persist across visits.
- The standalone HTML preview opens without a server in a modern browser. It includes example conversations and patches. Live prompts and real repository changes require the served app.

## Verify the installation

```sh
npm test
npm run preview:build
```

The tests exercise Node's HTTP parser, the browser's stream decoder, an executable Claude CLI fixture and a temporary Git repository. The suite covers resume arguments, UTF-8 boundaries, tool events, permission decisions, duplicate and stale handles, aborts, auth, per-project routing, history import, diff alignment, and review note formatting. The preview build writes `outputs/ergo-proxy-preview.html`.

The optional browser interaction suite has its own development dependencies. It runs the actual page and browser handlers against a local test fixture.

```sh
npm --prefix tests/browser ci
npm --prefix tests/browser test
node tests/run-file-io.mjs
```

The native Chromium suite covers file I/O, approvals, view changes and follow-ups. See [Testing](../README.md#testing) for the browser install and run commands.

The rendering profiles use the same JavaScript renderer and a simulated DOM. The transcript workload appends 48 chunks to a reply and compares 20 open or closed tool cards. The diff workload renders 2,000 removed lines and 2,000 added lines. Run from the source directory after installing the browser test dependencies.

```sh
node tests/browser/profile-transcript.mjs
node --expose-gc tests/browser/profile-large-diff.mjs unified
node --expose-gc tests/browser/profile-large-diff.mjs split
```

## Connect an existing front end

The Node server serves `public/` and the API from the same origin. API requests use `Authorization: Bearer <BRIDGE_TOKEN>` when configured. Set `X-Ergo-Proxy-Workspace` to an ID returned by `/api/workspaces` or omit it to use the default repository.

| Request | Response |
| --- | --- |
| `GET /api/workspaces` | Available project IDs and display names |
| `GET /api/sessions` | Recent saved Claude Code sessions in the selected repository |
| `GET /api/sessions/:uuid` | Sanitized transcript and session metadata, with a truncation flag |
| `GET /api/checkouts` | Configured worktrees of the same repository and their checked-out branches |
| `GET /api/pull-request` | Read-only branch, pull request, and GitHub checks; initiated by the user |
| `GET /api/status` | JSON with `workspace`, `branch` and `available` |
| `POST /api/chat` | An NDJSON stream. Send JSON with `prompt` and optional `sessionId`, `model`, and `mode`. Supply a unique UUID in the `X-Ergo-Proxy-Run` header to enable follow-ups. |
| `POST /api/permission` | Send a pending permission `id` and boolean `allow`. A decision can be consumed once. |
| `POST /api/chat/queue` | Queue a follow-up with `runId`, a unique item `id`, and `prompt`. |
| `DELETE /api/chat/queue` | Recall a pending item by `runId` and `id`. A consumed item stays in history. |
| `GET /api/chat/queue?runId=…&id=…` | Read the server receipt after a missed acknowledgement. |
| `GET /api/changes` | JSON containing files with path, status, line counts and unified patch |

Stream records use the types `session`, `text`, `tool`, `tool_result`, `permission`, `permission_closed`, `usage`, `rate_limit`, `queue_consumed`, `queue_closed`, `done` and `error`. Abort the streaming HTTP request to stop the underlying CLI process. The server starts Claude with its bidirectional stream-json interface and resumes by adding `--resume` on later turns.

## Official Claude Code interface

For Anthropic's own browser UI with execution on your server, run `claude remote-control` in the repository and open the URL it prints. This requires an eligible Claude subscription login and an organization policy that allows Remote Control. [Anthropic's Remote Control documentation](https://code.claude.com/docs/en/remote-control)
