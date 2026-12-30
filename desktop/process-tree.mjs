// For this runner's direct children only, spawned in their own session on
// POSIX. Never retain or signal a process group after the leader exits.
import {execFile} from 'node:child_process'
import {join} from 'node:path'

export function treeCancellation(child){
  const pid=child.pid
  const live=()=>Number.isSafeInteger(pid)&&pid>1&&pid!==process.pid&&child.pid===pid&&child.exitCode===null&&child.signalCode===null
  let stopping=false
  return ()=>{
    if(stopping||!live())return
    stopping=true
    const direct=err=>{if(live()&&err?.code!=='ESRCH')child.kill('SIGKILL')}
    if(process.platform==='win32'){
      const taskkill=join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe')
      execFile(taskkill,['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:3000,env:{NODE_V8_COVERAGE:''}},
        err=>{if(err)direct(err)})
      return
    }
    // A single killpg can race with a worker in the middle of spawning its
    // child. Freeze the group first, then include any late joiners in the
    // fatal signal. The runner still waits for close before releasing its lock.
    try{process.kill(-pid,'SIGSTOP')}catch(err){return direct(err)}
    const timer=setTimeout(()=>{
      if(!live())return
      try{process.kill(-pid,'SIGKILL')}catch(err){direct(err)}
    },25)
    child.once('exit',()=>clearTimeout(timer))
  }
}
