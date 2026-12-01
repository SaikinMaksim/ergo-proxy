# Ergo Proxy

A self-hosted browser workspace for Claude Code. Start a task from your laptop, inspect the command Claude wants to run, and send feedback on a specific line of the resulting Git diff. Your checkout and Claude credentials stay on the machine running the bridge.

[Download for Mac](downloads/ergo-proxy-macos.zip?raw=true) · [Download the offline demo](downloads/ergo-proxy.html?raw=true) · [Server setup and API](docs/guide.md)

![Ergo Proxy conversation in the offline demo, with the session list and review controls](docs/images/session-workspace.png)

## From a task to a reviewed change

- **Follow a run.** Read streamed replies, expand a Bash command to see its input and output, or queue the next instruction. You can take it back while the bridge confirms it is still pending.
- **Decide on a tool request.** Read the proposed operation and allow it once or deny it. On a phone, open the exact request from Changes, then return to the line you were reviewing.
- **Review a patch.** Switch between unified and side-by-side views, annotate either side, and carry the file, line and note into your next message. Complete UTF-8 patches can be copied for use with Git.
- **Pick up a conversation.** Switch between configured worktrees, reopen a saved Claude session, or export the conversation as JSON. Closing the live browser interrupts the active turn. Its saved history can be resumed later.

![Ergo Proxy Changes view with a Git patch and a staged inline review note](docs/images/diff-review.png)

Both images show the bundled offline example. Download the HTML demo above and open it in a browser to explore the same session.

## Open on a Mac

Unzip the Mac download and open **Ergo Proxy.app**. The launcher supports Apple silicon and Intel Macs running macOS 11 or later.

| Choose | What opens |
| --- | --- |
| **Open offline preview** | A sample conversation and Git diff. No account or installation needed. |
| **Open server** | Your existing Ergo Proxy server in the default browser. |
| **Start on this Mac** | A folder picker and the local bridge. Install Node.js 22+, Git and an authenticated Claude Code CLI first. |

The download uses ad-hoc signing. macOS may ask you to approve the first launch.

## Run from source

In the Ergo Proxy source directory, point the bridge at the repository you want to work on. The server has no npm runtime dependencies.

```sh
WORKSPACE_DIR="/absolute/path/to/your/project" npm start
```

Open [127.0.0.1:4173](http://127.0.0.1:4173). For a remote bridge, forward this port over SSH or configure an HTTPS reverse proxy and a bridge token. Bridge access grants the ability to act in the configured workspaces under the server's OS account. [Connection settings and deployment](docs/guide.md#run-on-your-server)

## Testing

The bridge suite uses temporary Git repositories and an executable CLI fixture. It runs without a Claude subscription or model requests.

| Command from the repository root | What it exercises |
| --- | --- |
| `npm test` | HTTP and streaming, sessions, approvals, Git patch fidelity, queue receipts and Mac launcher behavior on macOS |
| `npm --prefix tests/browser ci && npm --prefix tests/browser test` | The real client event handlers in a simulated DOM, including attachments, exports, drafts and diff review |
| `node tests/run-file-io.mjs` | A file I/O subset of the two suites above, after installing the browser test dependencies |
| `npm --prefix tests/browser run test:chromium` | Native browser interactions, downloads, tab lifecycle, mobile approvals and queued follow-ups |
| `npm run preview:build` | Builds the single-file offline demo |
| `scripts/build-macos.sh` | On macOS, builds, signs, unpacks and checks the universal launcher |

For the native suite, install its pinned Chromium build first. On Linux, run the following from the repository root.

```sh
(cd tests/browser && npm ci && npx --no-install playwright-core install --with-deps chromium)
npm --prefix tests/browser run test:chromium
```

On macOS, omit `--with-deps`, or set `CHROME_BIN` to an installed Chrome executable. [CI workflow](.github/workflows/test.yml)

Ergo Proxy is an independent client for the Claude Code CLI.
