import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingApprovals } from '../public/approval-navigation.js';

function session(id, projectId, requests, running = true) {
  return {id, projectId, messages:[{role:'assistant',inProgress:running,
    permissions:requests.map(([id,state])=>({id,state}))}]};
}

test('permission navigation prioritizes the selected session, its repository, then other live repositories', () => {
  const sessions = [
    session('other','server',[['other-approval','pending']]),
    session('stale','default',[['interrupted','pending']]),
    session('sibling','default',[['sibling-approval','pending']]),
    session('active',undefined,[['already-approved','allow'],['selected','pending'],['second','pending'],['expired','closed']]),
    session('done','default',[['old','pending']],false)
  ];
  const pending = () => pendingApprovals(sessions,'active','default',id=>id!=='stale');
  assert.deepEqual(pending().map(x=>x.request.id),['selected','second','sibling-approval','other-approval']);
  sessions[3].messages[0].permissions[1].state='sending';
  assert.equal(pending()[0].request.id,'second');
  sessions[3].messages[0].permissions[2].state='closed';
  assert.equal(pending()[0].session.id,'sibling');
});
