// The request banner receives focus before its click handler runs. Keep the
// reader's last interaction inside this particular rendering of the diff.
const lastTarget = new WeakMap();
const controls = 'button, select, textarea, [tabindex]';

export function trackReviewLocation(page) {
  const remember = event => lastTarget.set(page, event.target);
  page.addEventListener('focusin', remember);
  page.addEventListener('pointerdown', remember);
}

function lineFor(gutter) {
  return gutter && { key: gutter.dataset.noteKey, source: gutter.parentElement.querySelector('code')?.textContent };
}

function matchingGutter(page, key) {
  return [...page.querySelectorAll('.rv-annotate')].find(item => item.dataset.noteKey === key);
}

export function captureReviewLocation(container, readVisibleLine = true) {
  const page = container.querySelector('.rv-review-page');
  if (!page) return null;
  const active = page.contains(document.activeElement) ? document.activeElement : null;
  const target = active || lastTarget.get(page);
  const candidate = target?.closest(controls);
  const control = candidate === page && target !== page ? null : candidate;
  const note = target?.closest('[data-note-id]');
  let gutter = target?.closest('.rv-annotate') || target?.closest('.rv-code-row, .rv-split-cell')?.querySelector('.rv-annotate');
  if (!gutter && note) gutter = matchingGutter(page, note.dataset.noteId);
  if (!gutter && !control && readVisibleLine) {
    const bounds = page.getBoundingClientRect();
    gutter = [...page.querySelectorAll('.rv-annotate')].find(item => {
      const rect = item.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
  }
  const patch = page.querySelector('.rv-patch');
  return {
    path: page.querySelector('.rv-file-select')?.value || null,
    top: page.scrollTop,
    left: patch?.scrollLeft || 0,
    line: lineFor(gutter),
    focus: control && {
      role: control.tagName,
      className: control.classList[0],
      label: control.getAttribute('aria-label'),
      noteId: note?.dataset.noteId,
      selection: control.matches('textarea') ? [control.selectionStart,control.selectionEnd] : null
    },
    hadFocus: !!active
  };
}

export function restoreReviewLocation(container, location, navigate = true) {
  const page = container.querySelector('.rv-review-page');
  if (!page || !location) return '';
  const picker = page.querySelector('.rv-file-select');
  const patch = page.querySelector('.rv-patch');
  const fileChanged = location.path !== (picker?.value || null);
  const gutter = location.line && matchingGutter(page, location.line.key);
  const lineChanged = location.line && (!gutter || lineFor(gutter).source !== location.line.source);
  const focus = location.focus;
  let target, message = '';
  if (fileChanged) {
    target = picker || page;
    if (location.path) message = 'The original file is no longer in these changes. ' +
      (picker ? 'Showing ' + picker.value + '.' : 'Returned to the working tree.');
  } else if (lineChanged) {
    target = patch || picker || page;
    message = 'The original diff line changed. Returned to ' + location.path + '.';
  } else {
    if (focus) {
      target = focus.className === 'rv-line-number' ? gutter :
        [...page.querySelectorAll(controls)].find(item => item.tagName === focus.role &&
          item.classList.contains(focus.className) && item.getAttribute('aria-label') === focus.label &&
          item.closest('[data-note-id]')?.dataset.noteId === focus.noteId && !item.disabled);
    }
    target ||= gutter || patch || picker || page;
  }
  if (!navigate && (location.focus || location.line)) lastTarget.set(page,target);
  if (navigate || location.hadFocus) {
    target.focus({preventScroll:true});
    if (target.matches('textarea') && focus?.selection) target.setSelectionRange(...focus.selection);
  }
  page.scrollTop = fileChanged || lineChanged ? 0 : location.top;
  if (patch) patch.scrollLeft = fileChanged || lineChanged ? 0 : location.left;
  return message;
}
