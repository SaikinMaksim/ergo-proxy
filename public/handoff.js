const sessionIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function showClaudeHandoff({ session, dialog, close, toast }) {
  const canResume = !session?.example && sessionIdPattern.test(session?.remoteId ?? '');
  const terminalCommand = canResume ? 'claude --resume ' + session.remoteId : 'claude';
  let instruction = 'Open a terminal in your project directory on the server and start a Claude Code session.';
  if (canResume) {
    instruction = 'In your project directory on the server, resume this conversation using the same Claude Code account.';
  } else if (session?.example) {
    instruction = 'This example lives in Ergo Proxy. To try the official interface, start a new Claude Code session in your project directory on the server.';
  }
  if (session?.messages?.at(-1)?.inProgress) {
    instruction = 'Let the current turn finish or stop it in Ergo Proxy first. ' + instruction;
  }

  dialog('Continue in Claude Code', `
    <p>${instruction}</p>
    <label class="field" for="handoff-shell">Server terminal</label>
    <input class="input" id="handoff-shell" readonly spellcheck="false">
    <button class="secondary" data-copy-command="handoff-shell" type="button">Copy terminal command</button>
    <p style="margin-top: 1.25rem">Then enter this command at the Claude Code prompt and open the session link it displays in your browser.</p>
    <label class="field" for="handoff-remote">Claude Code prompt</label>
    <input class="input" id="handoff-remote" readonly spellcheck="false">
    <button class="secondary" data-copy-command="handoff-remote" type="button">Copy Remote Control command</button>
    <p style="margin-top: 1rem"><a href="https://code.claude.com/docs/en/remote-control" target="_blank" rel="noopener noreferrer">Remote Control setup and account requirements</a></p>
    <p id="handoff-status" role="status" aria-live="polite"></p>
    <div class="dlg-actions"><button type="button" class="primary" id="handoff-done">Done</button></div>
  `);

  const modal = document.getElementById('dialog');
  modal.querySelector('#handoff-shell').value = terminalCommand;
  modal.querySelector('#handoff-remote').value = '/remote-control';
  modal.querySelector('#handoff-done').onclick = close;
  for (const button of modal.querySelectorAll('[data-copy-command]')) {
    const field = modal.querySelector('#' + button.dataset.copyCommand);
    field.onclick = () => field.select();
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(field.value);
        if (button.isConnected) {
          modal.querySelector('#handoff-status').textContent = 'Command copied.';
          toast?.('Command copied');
        }
      } catch {
        if (!button.isConnected) return;
        field.focus();
        field.select();
        modal.querySelector('#handoff-status').textContent = 'Command selected. Use your device’s Copy action.';
      }
    };
  }
}
