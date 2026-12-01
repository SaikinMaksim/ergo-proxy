// The regular draft stays parked while the user edits a historical message.
export class SessionDrafts {
  constructor(text = '') {
    this.regular = {text, files:[]};
    this.resend = null;
  }

  get current() {
    return this.resend || this.regular;
  }

  editPrevious(message, index) {
    if (this.resend) return this.resend.sourceIndex === index;
    this.resend = {
      sourceIndex:index,
      text:message.text || '',
      files:(message.attachments || []).map(file => ({...file}))
    };
    return true;
  }

  finishResend() {
    this.resend = null;
  }
}
