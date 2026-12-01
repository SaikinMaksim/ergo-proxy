import {icon} from './icons.js';

const corners=['top-left','top-right','bottom-left','bottom-right'];
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

function savedPane(id) {
  let saved;
  try { saved=JSON.parse(localStorage.getItem('ergo-proxy:terminal:'+id)); } catch {}
  return {
    mode:['full','minimized'].includes(saved?.mode) ? saved.mode : 'closed',
    selected:typeof saved?.selected==='string' ? saved.selected : '',
    corner:corners.includes(saved?.corner) ? saved.corner : 'bottom-right',
    width:clamp(Number(saved?.width)||300,208,640),
    height:clamp(Number(saved?.height)||132,88,440)
  };
}

function bashCalls(messages) {
  const calls=[];
  for (const [messageIndex,message] of messages.entries()) {
    for (const [toolIndex,tool] of (message.tools || []).entries()) {
      if (tool.name!=='Bash') continue;
      calls.push({
        key:tool.id || 'position:'+messageIndex+'-'+toolIndex,
        command:tool.input?.command || tool.detail || '',
        output:tool.output,
        failed:!!tool.isError, clipped:!!tool.truncated, clippedInput:!!tool.inputTruncated,
        pending:!!message.inProgress
      });
    }
  }
  return calls;
}

export function createTerminalPane({full,dock,floating,content,invoker,onShowFull}) {
  const pane=document.createElement('section');
  pane.className='terminal-pane';
  pane.setAttribute('aria-label','Terminal');
  pane.innerHTML='<header class="terminal-head"><span class="terminal-title">'+icon('terminal',16)+'Terminal</span>'+
    '<select aria-label="Command history" class="terminal-history" hidden></select>'+
    '<button type="button" class="terminal-toggle"></button>'+
    '<button type="button" class="terminal-close" aria-label="Close terminal" title="Close terminal">'+icon('x',15)+'</button></header>'+
    '<div class="terminal-screen" tabindex="0" role="region" aria-label="Terminal output">'+
    '<pre class="terminal-command"></pre><pre class="terminal-output"></pre><div class="terminal-status" role="status"></div></div>'+
    '<button type="button" class="terminal-grip" aria-label="Resize terminal preview with arrow keys" title="Resize preview"></button>';
  const find=name=>pane.querySelector('.terminal-'+name);
  const title=find('title'), header=find('head'), select=find('history'), toggle=find('toggle'), screen=find('screen');
  const command=find('command'), output=find('output'), status=find('status'), grip=find('grip');
  const states=new Map();
  let activeId='', state, calls=[], opener, lastOptions='', lastSelection='', minimizedStyle='', composer, running=false;
  const persist=()=>{
    try { localStorage.setItem('ergo-proxy:terminal:'+activeId,JSON.stringify(state)); } catch {}
  };
  function position() {
    pane.dataset.corner=state.corner;
    pane.style.setProperty('--terminal-width',state.width+'px');
    pane.style.setProperty('--terminal-height',state.height+'px');
  }
  function clearance() {
    const height=composer?.getBoundingClientRect().height || 0;
    floating.style.setProperty('--terminal-composer',height+'px');
  }
  const observer=typeof ResizeObserver==='function' ? new ResizeObserver(clearance) : null;
  function paint() {
    const mode=state?.mode || 'closed';
    const minimized=mode==='minimized';
    const slot=minimized ? (dock.closest('aside').hidden ? floating : dock) : full;
    full.hidden=mode!=='full';
    dock.hidden=!minimized || slot!==dock;
    floating.hidden=!minimized || slot!==floating;
    if (mode==='closed') { pane.remove(); return; }
    const focused=pane.contains(document.activeElement) ? document.activeElement : null;
    if (pane.parentNode!==slot) {
      slot.append(pane);
      if (focused && focused!==grip && focused!==title) focused.focus({preventScroll:true});
    }
    const placement=minimized ? slot===floating ? 'floating' : 'docked' : 'full';
    pane.dataset.placement=placement;
    if (placement!==minimizedStyle) {
      toggle.innerHTML=minimized ? icon('external-link',13)+'<span>Restore</span>' : icon('minus',15)+'<span>Minimize</span>';
      toggle.setAttribute('aria-label',minimized ? 'Restore terminal' : 'Minimize terminal');
      minimizedStyle=placement;
    }
    title.tabIndex=slot===floating ? 0 : -1;
    title.title=slot===floating ? 'Drag to a corner or move with arrow keys' : '';
    if (slot===floating) title.setAttribute('aria-label','Terminal preview. Move with arrow keys.');
    else title.removeAttribute('aria-label');
    grip.hidden=slot!==floating;
    position();
    const options=JSON.stringify(calls.map(call=>[call.key,call.command]));
    if (lastOptions!==options) {
      select.replaceChildren(...calls.map((call,i)=>{
        const option=document.createElement('option');
        option.value=call.key; option.textContent=(i+1)+'. '+(call.command || 'Command unavailable');
        return option;
      }));
      lastOptions=options;
    }
    const call=calls.find(item=>item.key===state.selected) || calls.at(-1);
    select.hidden=minimized || calls.length<2;
    if (call) select.value=call.key;
    const label=call && (call.command ? '$ '+call.command : 'Command unavailable.');
    if (command.textContent!==(label || '')) command.textContent=label || '';
    command.hidden=!call;
    const text=typeof call?.output==='string' ? call.output : '';
    if (output.textContent!==text) output.textContent=text;
    output.hidden=!text;
    let message='';
    if (!call) message='No Bash commands in this session.';
    else if (typeof call.output!=='string') message=call.pending && running ? 'Waiting for command output…' : 'No result was recorded.';
    else if (call.failed) message='Command failed.';
    else if (!text && !call.clipped) message='Command completed without output.';
    if (call?.clipped) message+=(message ? ' ' : '')+'Output was truncated by the server.';
    if (call?.clippedInput) message+=(message ? ' ' : '')+'Command input was truncated by the server.';
    if (status.textContent!==message) status.textContent=message;
    status.hidden=!message;
    if (lastSelection!==(call?.key || '')) { screen.scrollTop=0; lastSelection=call?.key || ''; }
  }

  function update(session,messages=[],live=false) {
    if ((session?.id || '')!==activeId) {
      activeId=session?.id || '';
      opener=null; lastSelection='';
      if (activeId && !states.has(activeId)) states.set(activeId,savedPane(activeId));
      state=states.get(activeId);
    }
    running=live;
    const nextComposer=content.querySelector('.rch-dock');
    if (composer!==nextComposer) {
      observer?.disconnect(); composer=nextComposer;
      if (composer) observer?.observe(composer);
      clearance();
    }
    if (state?.mode!=='closed') calls=bashCalls(messages);
    paint();
  }
  function open(messages,key,target) {
    if (!state) return;
    if (target) opener=target;
    calls=bashCalls(messages);
    if (key) state.selected=key;
    state.mode='full';
    onShowFull();
    persist(); paint(); screen.focus({preventScroll:true});
  }
  toggle.onclick=()=>{
    if (state.mode==='full' && select.value) state.selected=select.value;
    state.mode=state.mode==='full' ? 'minimized' : 'full';
    if (state.mode==='full') onShowFull();
    persist(); paint();
    (state.mode==='full' ? screen : toggle).focus({preventScroll:true});
  };
  find('close').onclick=()=>{
    state.mode='closed'; persist(); paint();
    (opener?.isConnected ? opener : invoker())?.focus({preventScroll:true});
  };
  select.onchange=()=>{ state.selected=select.value; persist(); paint(); };
  function resizeBy(dx,dy) {
    const bounds=floating.getBoundingClientRect();
    const maxW=Math.max(208,Math.min(640,bounds.width || 640));
    const maxH=Math.max(88,Math.min(440,bounds.height || 440));
    const current=pane.getBoundingClientRect();
    state.width=clamp((current.width || state.width)+(state.corner.endsWith('left') ? dx : -dx),208,maxW);
    state.height=clamp((current.height || state.height)+(state.corner.startsWith('top') ? dy : -dy),88,maxH);
    position();
  }
  function gesture(event) {
    if (pane.dataset.placement!=='floating' || event.button!==0) return;
    const resize=event.currentTarget===grip;
    if (!resize && event.target.closest('button,select')) return;
    const target=event.currentTarget, gestureState=state;
    const bounds=floating.getBoundingClientRect(), start=pane.getBoundingClientRect();
    const originalX=event.clientX, originalY=event.clientY;
    let previousX=originalX, previousY=originalY;
    const move=e=>{
      if (e.pointerId!==event.pointerId || gestureState!==state) return;
      if (resize) resizeBy(e.clientX-previousX,e.clientY-previousY);
      else {
        const left=clamp(start.left+e.clientX-originalX,bounds.left,Math.max(bounds.left,bounds.right-start.width));
        const top=clamp(start.top+e.clientY-originalY,bounds.top,Math.max(bounds.top,bounds.bottom-start.height));
        pane.style.transform='translate('+(left-start.left)+'px,'+(top-start.top)+'px)';
      }
      previousX=e.clientX; previousY=e.clientY;
    };
    const finish=e=>{
      if (e.pointerId!==event.pointerId) return;
      if (gestureState===state && !resize && e.type==='pointerup' && (e.clientX!==originalX || e.clientY!==originalY)) {
        const centerX=start.left+start.width/2+e.clientX-originalX;
        const centerY=start.top+start.height/2+e.clientY-originalY;
        state.corner=(centerY<bounds.top+bounds.height/2?'top':'bottom')+'-'+(centerX<bounds.left+bounds.width/2?'left':'right');
      }
      pane.style.transform='';
      if (gestureState===state) { position(); persist(); }
      target.removeEventListener('pointermove',move);
      target.removeEventListener('pointerup',finish);
      target.removeEventListener('pointercancel',finish);
      target.removeEventListener('lostpointercapture',finish);
    };
    target.setPointerCapture?.(event.pointerId);
    target.addEventListener('pointermove',move);
    for (const type of ['pointerup','pointercancel','lostpointercapture']) target.addEventListener(type,finish);
    event.preventDefault();
  }
  header.addEventListener('pointerdown',gesture); grip.addEventListener('pointerdown',gesture);
  pane.addEventListener('keydown',e=>{
    if (pane.dataset.placement!=='floating' || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
    if (e.target!==title && e.target!==grip) return;
    e.preventDefault(); e.stopPropagation();
    const dx=e.key==='ArrowRight' ? 16 : e.key==='ArrowLeft' ? -16 : 0;
    const dy=e.key==='ArrowDown' ? 16 : e.key==='ArrowUp' ? -16 : 0;
    if (e.target===grip) resizeBy(dx,dy);
    else {
      const [vertical,horizontal]=state.corner.split('-');
      state.corner=(dy ? dy>0 ? 'bottom' : 'top' : vertical)+'-'+(dx ? dx>0 ? 'right' : 'left' : horizontal);
      position();
    }
    persist();
  });
  return {update,open};
}
