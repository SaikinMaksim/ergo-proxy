import http from 'node:http';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {exchange} from '../helpers/http-file-io.mjs';

// Model macOS socket binding and Launch Services. The actual launcher, server
// entry point, workspace validation and HTTP handlers run in the subprocess.
if (process.argv[1]?.endsWith('/server.mjs')) {
  const execFile = childProcess.execFile;
  childProcess.execFile = function(file, args, ...rest) {
    if (file !== '/usr/bin/open') return execFile.call(this,file,args,...rest);
    console.log('OPEN '+JSON.stringify(args));
    rest.at(-1)(null,{stdout:'',stderr:''});
  };
  syncBuiltinESMExports();
  http.Server.prototype.listen = function(port,host,ready) {
    console.log('BIND '+JSON.stringify([port,host]));
    if (process.env.MAC_LAUNCH_FIXTURE === 'busy') {
      queueMicrotask(() => this.emit('error',Object.assign(new Error('busy'),{code:'EADDRINUSE'})));
      return this;
    }
    this.address = () => ({port:51234,address:host});
    this.close = () => { console.log('CLOSED LISTENER'); };
    this.closeAllConnections = () => { console.log('CLOSED CONNECTIONS'); };
    setImmediate(async () => {
      ready();
      const {body,status} = await exchange(this,'GET','/api/workspaces',{headers:{host:'localhost'}});
      console.log('WORKSPACES '+status+' '+body.toString());
      process.emit('SIGTERM');
    });
    return this;
  };
}
