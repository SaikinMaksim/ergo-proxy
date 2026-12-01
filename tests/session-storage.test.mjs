import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {sessionRecords, reviewRecords} from '../public/record-store.js';
import {legacyFingerprint} from '../public/legacy-fingerprint.js';

function sharedStorage() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.get(key) ?? null; },
    setItem(key,value) { values.set(key,String(value)); },
    removeItem(key) { values.delete(key); }
  };
}
const session = id => ({id,title:id,messages:[],pinned:false});

test('closing a stale tab last cannot remove newer sessions and review notes',()=>{
  const storage=sharedStorage();
  const older=sessionRecords(storage);
  older.save('one',session('one'));
  const [[,old]]=older.list();
  const newer=sessionRecords(storage);
  newer.list();
  newer.save('two',session('two'));
  const notes=reviewRecords(storage,'two');
  const note={path:'src/index.js',side:'after',line:15,source:'return value;',body:'Handle an empty value.'};
  notes.save('line-15',note);
  // Even an unnecessary attempt to flush an unchanged stale snapshot is inert.
  const count=storage.length;
  assert.equal(older.save('one',old).unchanged,true);
  assert.equal(storage.length,count);
  assert.deepEqual(sessionRecords(storage).list().map(([id])=>id).sort(),['one','two']);
  assert.deepEqual(reviewRecords(storage,'two').list(),[['line-15',note]]);
});

test('stale tab changing metadata merges the latest persisted transcript',()=>{
  const storage=sharedStorage(), a=sessionRecords(storage), b=sessionRecords(storage);
  a.save('s',session('s'));
  const [[,left]]=a.list(), [[,right]]=b.list();
  right.messages.push({role:'assistant',text:'New reply'});
  b.save('s',right);
  left.pinned=true;
  const merged=a.save('s',left);
  assert.deepEqual(merged.fields.messages,right.messages);
  assert.equal(merged.recovered,null);
  assert.deepEqual(sessionRecords(storage).list()[0][1],{...right,pinned:true});
});

test('overlapping transcript edits keep both revisions as accessible sessions',()=>{
  const storage=sharedStorage(), a=sessionRecords(storage), b=sessionRecords(storage);
  a.save('s',session('s'));
  const [[,left]]=a.list(), [[,right]]=b.list();
  right.messages.push({role:'user',text:'right'}); b.save('s',right);
  left.messages.push({role:'user',text:'left'});
  const write=a.save('s',left);
  assert.ok(write.recovered);
  const reopened=sessionRecords(storage).list().map(([,s])=>s);
  assert.deepEqual(reopened.map(s=>s.messages[0].text).sort(),['left','right']);
  assert.ok(reopened.find(s=>s.title.endsWith('(recovered copy)')));
});

test('simultaneous publications against the same parent retain both transcripts',()=>{
  const storage=sharedStorage(), a=sessionRecords(storage), b=sessionRecords(storage);
  a.save('s',session('s'));
  const [[,left]]=a.list(), [[,right]]=b.list();
  left.messages.push({role:'user',text:'left'}); right.messages.push({role:'user',text:'right'});
  const original=storage.setItem.bind(storage);
  storage.setItem=(key,val)=>{
    storage.setItem=original;
    b.save('s',right); // Publishes after the other writer's revision check.
    original(key,val);
  };
  a.save('s',left);
  const values=sessionRecords(storage).list().map(([,s])=>s.messages[0].text).sort();
  assert.deepEqual(values,['left','right']);
});

test('removing a review note keeps unrelated notes and preserves a concurrent edit',()=>{
  const storage=sharedStorage(), a=reviewRecords(storage,'s'), b=reviewRecords(storage,'s');
  a.save('line-a',{body:'Initial'});
  a.list(); b.list();
  b.save('line-b',{body:'Second note'});
  b.save('line-a',{body:'Revised'});
  const write=a.save('line-a',null);
  assert.ok(write.recovered);
  assert.deepEqual(reviewRecords(storage,'s').list().map(([,n])=>n.body).sort(),['Revised','Second note']);
});

test('reading during revision publication does not recover the superseded parent',()=>{
  const storage=sharedStorage(), author=sessionRecords(storage);
  author.save('a',session('a'));
  const reader=sessionRecords(storage);
  const remove=storage.removeItem.bind(storage);
  storage.removeItem=key=>{
    storage.removeItem=remove;
    assert.deepEqual(reader.list().map(([,value])=>value.title),['New title']);
    remove(key);
  };
  author.save('a',{...session('a'),title:'New title'});
  assert.equal(sessionRecords(storage).list().length,1);
});

test('a newly recovered note can be deleted before the next reload',()=>{
  const storage=sharedStorage(), a=reviewRecords(storage,'s'), b=reviewRecords(storage,'s');
  a.save('line',{body:'Initial'});
  b.list();
  b.save('line',{body:'Second tab'});
  const result=a.save('line',{body:'First tab'});
  a.save(result.recovered[0],null);
  assert.deepEqual(reviewRecords(storage,'s').list(),[['line',{body:'First tab'}]]);
});

test('legacy migration preserves divergent transcripts once across old-tab republishes',()=>{
  const storage=sharedStorage(), legacy={...session('s'),draft:{text:'draft',attachments:[{name:'a.txt',content:'a'}]}};
  const first=sessionRecords(storage);
  assert.equal(first.importLegacy('s',legacy),'s');
  const [[,live]]=first.list();
  live.messages.push({role:'assistant',text:'Upgraded browser'});
  first.save('s',live);
  const oldTab={...legacy,messages:[{role:'assistant',text:'Pre-upgrade browser'}]};
  const second=sessionRecords(storage);
  assert.equal(second.importLegacy('s',legacy),'s');
  const recoveredId=second.importLegacy('s',oldTab);
  assert.notEqual(recoveredId,'s');
  assert.equal(sessionRecords(storage).importLegacy('s',oldTab),recoveredId);
  const saved=Object.fromEntries(sessionRecords(storage).list());
  assert.deepEqual(Object.keys(saved).sort(),['s',recoveredId]);
  assert.deepEqual(saved.s.messages,live.messages);
  assert.deepEqual(saved[recoveredId].messages,oldTab.messages);
  assert.equal(saved[recoveredId].id,recoveredId);
  assert.deepEqual(saved[recoveredId].draft,legacy.draft);
});

test('distinct legacy notes on one line survive once, and earlier tabs cannot resurrect deleted notes',()=>{
  const storage=sharedStorage(), a=reviewRecords(storage,'s'), b=reviewRecords(storage,'s');
  a.importLegacy('line',{body:'Tab A'});
  a.save('line',{body:'Updated after migration'});
  const other=b.importLegacy('line',{body:'Tab B'});
  assert.notEqual(other,'line');
  assert.deepEqual(b.list().map(([,n])=>n.body).sort(),['Tab B','Updated after migration']);
  b.save(other,null);
  const reopened=reviewRecords(storage,'s');
  assert.equal(reopened.importLegacy('line',{body:'Tab B'}),other);
  reopened.list();
  reopened.save('line',null);
  reopened.importLegacy('line',{body:'Tab A'});
  reopened.importLegacy('line',{body:'Previously unseen obsolete note'});
  assert.deepEqual(reviewRecords(storage,'s').list(),[]);
});

test('migration fingerprints use stable SHA-256 receipts across field order, UTF-8 and block boundaries',()=>{
  for (const text of ['','🗂️','1234'.repeat(14),'a'.repeat(256)]) {
    const canonical=JSON.stringify({a:[{a:1,z:text}],z:text});
    assert.equal(legacyFingerprint({z:text,a:[{z:text,a:1}]}),createHash('sha256').update(canonical).digest('hex'));
  }
});
