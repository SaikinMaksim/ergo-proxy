#!/usr/bin/env node
// Emits representative Claude Code stream-json without a network or account.
const fs = require('node:fs');
const { createInterface } = require('node:readline');
const argv = process.argv.slice(2);
const sessionId = 'c897243c-68db-42da-a015-5cb7dc46de6b';

function emit(event) {
  process.stdout.write(JSON.stringify(event) + '\n');
}
function assistant(content) {
  return {type:'assistant', message:{id:'m1', type:'message', role:'assistant', content}};
}
function delta(text) {
  return {type:'stream_event', event:{type:'content_block_delta', index:0, delta:{type:'text_delta', text}}};
}
function finish(result) {
  emit({type:'result', subtype:'success', is_error:false, result, session_id:sessionId});
}

async function run() {
  if (argv.includes('--version') || argv.includes('-v')) {
    process.stdout.write('2.1.0 (Claude Code fixture)\n');
    return;
  }
  const lines = createInterface({input:process.stdin, crlfDelay:Infinity});
  const input = lines[Symbol.asyncIterator]();
  try {
    const message = JSON.parse((await input.next()).value);
    if (message.type !== 'user' || message.message.role !== 'user') throw Error('Expected user message');
    const prompt = message.message.content;
    fs.writeFileSync('.fixture-pid', String(process.pid));
    emit({type:'system',subtype:'init',session_id:sessionId});
    if (prompt === 'wait for cancellation') {
      emit(delta('Waiting'));
      await new Promise(() => { setInterval(() => {}, 1000); });
    } else if (prompt === 'fail this turn') {
      emit({type:'result', subtype:'error_during_execution', is_error:true, result:'Fixture execution failed.'});
      process.exitCode = 1;
    } else if (prompt === 'report sparse usage') {
      emit({type:'rate_limit_event', rate_limit_info:{status:'unknown',resetsAt:1}});
      emit({type:'rate_limit_event', rate_limit_info:{status:'allowed_warning',resetsAt:'unavailable'}});
      emit({type:'rate_limit_event', rate_limit_info:{status:'allowed'}});
      emit({type:'rate_limit_event', rate_limit_info:{status:'rejected',resetsAt:1800000000,canUserPurchaseCredits:true}});
      emit({type:'result', subtype:'error_during_execution', is_error:true, result:'Limit reached',
        usage:{input_tokens:0,output_tokens:8,cache_read_input_tokens:null,cache_creation_input_tokens:-1,service_tier:'private'}});
      process.exitCode = 1;
    } else if (prompt === 'show command output') {
      const use = {type:'tool_use',id:'shell-1',name:'Bash',input:{command:'npm test',description:'Run tests',extra:'do not send'}};
      const stream = event => emit({type:'stream_event',event});
      stream({type:'message_start',message:{id:'m1'}});
      emit(delta('Inspecting.'));
      stream({type:'content_block_start',index:1,content_block:{...use,input:{}}});
      const json = JSON.stringify(use.input);
      for (const fragment of [json.slice(0,8), json.slice(8)]) {
        stream({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:fragment}});
      }
      stream({type:'content_block_stop',index:1});
      emit(assistant([use]));
      const result = {type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'shell-1',is_error:true,
        content:[{type:'text',text:'Тест ✗'},{type:'image',source:{type:'base64',data:'privateImagePayload'}},
                 {type:'text',text:'one assertion failed'}]}]}};
      emit({...result,parent_tool_use_id:'subagent'});
      emit(result);
      emit(result);
      emit({type:'assistant',message:{role:'assistant',id:'m2',content:[{type:'text',text:'Review the failure.'}]}});
      finish('Review the failure.');
    } else if (prompt === 'request permission' || prompt === 'withdraw one of two requests') {
      const proposedEdit = {file_path:'README.md', old_string:'Old line', new_string:'New line'};
      if (prompt === 'withdraw one of two requests') {
        emit({type:'control_request', request_id:'fixture-withdrawn', request:{
          subtype:'can_use_tool',tool_name:'Read',input:{file_path:'notes.md'}
        }});
      }
      emit({type:'control_request', request_id:'fixture-permission', request:{
        subtype:'can_use_tool',tool_name:'Edit',input:proposedEdit
      }});
      if (prompt === 'withdraw one of two requests') {
        emit({type:'control_cancel_request', request_id:'fixture-withdrawn'});
      }
      const answer = JSON.parse((await input.next()).value);
      fs.writeFileSync('.fixture-decision', JSON.stringify(answer));
      finish('Decision received');
    } else {
      fs.writeFileSync('.fixture-invocation', JSON.stringify({argv, prompt}));
      emit({type:'stream_event',event:{type:'message_start',message:{id:'m1'}}});
      emit({type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'text',text:''}}});
      emit(delta('Hello '));
      emit(delta('world.'));
      emit({type:'stream_event',event:{type:'content_block_stop',index:0}});
      emit(assistant([{type:'text',text:'Hello world.'}]));
      emit(assistant([{type:'tool_use',id:'t1',name:'Read',input:{file_path:'README.md'}}]));
      finish('Hello world.');
    }
  } finally { lines.close(); }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
