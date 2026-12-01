import {legacyFingerprint} from './legacy-fingerprint.js';

// Each physical key is an immutable revision of one logical record. Publishing
// before retiring the exact predecessor means concurrent tabs can't erase a
// revision they never saw, even when both read before either writes.
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const equal = (left,right) => JSON.stringify(left) === JSON.stringify(right);
const uniqueId = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2);

export function createRecordStore(storage, namespace, recover) {
  const bases = new Map();
  const prefix = 'ergo-proxy:v2:' + namespace + ':';
  const recordPrefix = id => prefix + encodeURIComponent(id) + '/';
  function scan(keyPrefix) {
    const keys = [];
    for (let i=0; i<storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(keyPrefix)) keys.push(key);
    }
    const records = [];
    for (const key of keys) {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const rec = JSON.parse(raw);
      if (rec && typeof rec.id==='string' && rec.rev && rec.key===key) records.push(rec);
    }
    return records;
  }
  function publish(id,value,parents) {
    const rev = uniqueId();
    const key = recordPrefix(id) + rev;
    const record = {id,rev,key,tick:1+Math.max(0,...parents.map(rec=>rec.tick)),parents:parents.map(rec=>rec.rev),value:clone(value)};
    storage.setItem(key,JSON.stringify(record));
    for (const parent of parents) storage.removeItem(parent.key);
    return record;
  }
  function preserve(rec) {
    if (!rec.value) return null;
    const id = rec.id + '~' + rec.rev;
    const value = recover(clone(rec.value),id);
    // Deterministic destination makes concurrent reconciliation idempotent.
    const rev = 'recovered-' + rec.rev, key = recordPrefix(id) + rev;
    const copy = {id,key,rev,tick:1,value};
    const existing = scan(recordPrefix(id));
    if (existing.length) {
      const current=existing.sort((a,b)=>b.tick-a.tick)[0];
      bases.set(id,current);
      return current.value === null ? null : current;
    }
    storage.setItem(key,JSON.stringify(copy));
    bases.set(id,copy);
    return copy;
  }
  function reconcile(rows) {
    // A reader may see the new revision just before its writer retires the
    // parent. Only heads with distinct ancestry represent concurrent edits.
    const retired=new Set(rows.flatMap(row=>row.parents || []));
    rows=rows.filter(row=>{
      if (!retired.has(row.rev)) return true;
      storage.removeItem(row.key);
      return false;
    });
    rows.sort((a,b)=>b.tick-a.tick || b.rev.localeCompare(a.rev));
    // Two simultaneous writers can publish two heads. Retain every divergent
    // value as a separately addressable copy before compacting either branch.
    const primary = rows[0] || null;
    for (const other of rows.slice(1)) {
      if (!equal(primary.value, other.value)) preserve(other);
      storage.removeItem(other.key);
    }
    return primary;
  }
  function head(id) { return reconcile(scan(recordPrefix(id))); }
  function list() {
    const groups = new Map();
    for (const record of scan(prefix)) {
      if (!groups.has(record.id)) groups.set(record.id,[]);
      groups.get(record.id).push(record);
    }
    let hadSiblings = false;
    for (const records of groups.values()) {
      if (records.length > 1) { reconcile(records); hadSiblings = true; }
    }
    const records = hadSiblings ? scan(prefix) : [...groups.values()].map(group=>group[0]);
    return records.filter(rec=>rec.value!==null).map(rec=>{
      bases.set(rec.id,rec);
      return [rec.id,clone(rec.value)];
    });
  }
  function save(id,value) {
    const previous = bases.get(id);
    const base = previous?.value ?? null;
    if(equal(base,value)) return {unchanged:true};
    const latest = head(id);
    let next = value, recovered = null;
    if (latest && latest.rev !== previous?.rev) {
      const current = latest.value;
      if (equal(current,value)) {bases.set(id,latest);return {unchanged:true};}
      if (base && current && value) {
        next = {...current};
        let conflict = false;
        for (const key of new Set([...Object.keys(base),...Object.keys(value)])) {
          if (equal(value[key],base[key])) continue;
          conflict ||= !equal(current[key],base[key]) && !equal(current[key],value[key]);
          if (Object.hasOwn(value,key)) next[key]=value[key]; else delete next[key];
        }
        if (conflict) recovered=preserve(latest);
      } else if (current) recovered=preserve(latest);
    }
    // Existing values may contain live stream objects referenced by the chat
    // controller. Return only externally merged fields for the caller to update.
    const fields = {};
    if (value && next) for (const key of new Set([...Object.keys(next),...Object.keys(value)])) {
      if (!equal(next[key],value[key])) fields[key]=clone(next[key]);
    }
    bases.set(id,publish(id,next,latest ? [latest] : []));
    return {fields,recovered:recovered && [recovered.id,clone(recovered.value)]};
  }
  function importLegacy(id,value) {
    const fingerprint=legacyFingerprint(value);
    const receipt='ergo-proxy:import:' + namespace + ':' + encodeURIComponent(id) + '/' + fingerprint;
    const done=storage.getItem(receipt);
    if (done !== null) return done;
    const current=head(id);
    let destination=id;
    if (!current) bases.set(id,publish(id,value,[]));
    else if (current.value && !equal(current.value,value) && legacyFingerprint(current.value)!==fingerprint) {
      destination=id+'~legacy-'+fingerprint;
      // A tombstone counts as an existing destination. An old tab cannot
      // recreate a note the user has explicitly removed since migration.
      if (!head(destination)) bases.set(destination,publish(destination,recover(clone(value),destination),[]));
    }
    storage.setItem(receipt,destination);
    return destination;
  }
  return {list,save,importLegacy,prefix};
}

export function sessionRecords(storage) {
  return createRecordStore(storage,'session',(value,id)=>({...value,id,title:value.title+' (recovered copy)'}));
}
export function reviewRecords(storage,sessionId) {
  return createRecordStore(storage,'notes/'+encodeURIComponent(sessionId),(value)=>({...value,recovered:true}));
}
