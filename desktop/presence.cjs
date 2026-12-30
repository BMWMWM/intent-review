'use strict'
// An advisory veto for the short-lived bridge. This is not a project grant.
// Only the single-instance owner writes the file. No paths or messages go in it.
const fs=require('node:fs')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const tree=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const info=file=>fs.lstatSync(file,{throwIfNoEntry:false})
const identity=s=>s&&[s.dev,s.ino,s.birthtimeMs].join(':')
const stamp=s=>s&&[identity(s),s.size,s.ctimeMs,s.mtimeMs,s.mode,s.nlink].join(':')
const check=ok=>{if(!ok)throw Error('无法核对本机项目状态。')}
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():
  a===b||process.platform==='darwin'&&/^\/(?:tmp|var)(?:\/|$)/.test(b)&&a==='/private'+b

function running(pid){
  if(pid===process.pid)return true
  try{process.kill(pid,0);return true}catch(err){return err.code!=='ESRCH'}
}
function valid(record){
  return record&&Object.keys(record).length===4&&Number.isSafeInteger(record.pid)&&
    record.pid>0&&record.pid<=2147483647&&(record.worktree===null||tree(record.worktree))&&
    typeof record.paused==='boolean'&&Array.isArray(record.closed)&&record.closed.length<=4096&&record.closed.every(tree)
}
function presence(userData){
  const base=typeof userData==='string'&&path.isAbsolute(userData)?path.resolve(userData):null
  const file=base&&path.join(base,'project-presence.json')
  function directory(create=false){
    check(base&&base!==path.parse(base).root)
    if(!info(base)){
      if(!create)return null
      const parent=path.dirname(base)
      check(same(fs.realpathSync(parent),parent))
      fs.mkdirSync(base,{mode:0o700})
    }
    const s=info(base)
    check(s?.isDirectory()&&same(fs.realpathSync(base),base))
    if(process.getuid)check(s.uid===process.getuid()&&!(s.mode&0o022))
    return identity(s)
  }
  function read(dir){
    if(!dir)return {}
    const before=info(file)
    if(!before)return {}
    check(before.isFile()&&before.nlink===1&&before.size<=300000)
    if(process.getuid)check(before.uid===process.getuid()&&(before.mode&0o777)===0o600)
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
    try{
      const revision=stamp(before)
      check(stamp(fs.fstatSync(fd))===revision&&directory()===dir)
      const data=Buffer.alloc(before.size)
      check(fs.readSync(fd,data,0,data.length,0)===data.length)
      check(stamp(fs.fstatSync(fd))===revision&&stamp(info(file))===revision&&directory()===dir)
      const record=JSON.parse(data.toString('utf8'))
      check(valid(record))
      return {record,revision}
    }finally{fs.closeSync(fd)}
  }
  return {
    update(worktree,closedProjects=new Set(),paused=false){
      try{
        check(closedProjects instanceof Set&&closedProjects.size<=4096)
        const next={pid:process.pid,worktree,closed:[...closedProjects],paused}
        check(valid(next))
        const dir=directory(true),{record,revision}=read(dir)
        if(record&&record.pid!==process.pid&&running(record.pid))return false
        const temp=file+'.'+randomUUID()+'.tmp'
        const fd=fs.openSync(temp,'wx',0o600)
        const staged=identity(fs.fstatSync(fd))
        try{
          fs.writeFileSync(fd,JSON.stringify(next))
          fs.fsyncSync(fd)
          check(directory()===dir&&identity(info(temp))===staged&&info(temp).nlink===1&&stamp(info(file))===revision)
          if(revision)fs.renameSync(temp,file)
          else fs.linkSync(temp,file)
        }finally{
          fs.closeSync(fd)
          if(directory()===dir&&identity(info(temp))===staged)fs.unlinkSync(temp)
        }
        return true
      }catch{return false}
    },
    allows(worktree){
      try{
        check(tree(worktree))
        const {record}=read(directory())
        if(!record||!running(record.pid))return true
        return !record.paused&&!record.closed.includes(worktree)&&(!record.worktree||record.worktree===worktree)
      }catch{return false}
    },
    clear(){
      try{
        const dir=directory(),{record,revision}=read(dir)
        if(!record)return true
        if(record.pid!==process.pid)return false
        check(directory()===dir&&stamp(info(file))===revision)
        fs.unlinkSync(file)
        return true
      }catch{return false}
    }
  }
}
module.exports={presence}
