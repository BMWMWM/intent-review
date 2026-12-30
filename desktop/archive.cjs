// User opt-in only. No original chats, logs, report bodies, editable notes or script grants.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const days=30,limit=3*1024*1024,age=days*86400000
const okHash=t=>typeof t==='string'&&/^[0-9a-f]{64}$/.test(t)
const clean=(v,n=420)=>typeof v==='string'?v.replace(/[\p{Cc}]+/gu,' ').replace(/(?:password|secret|口令|密码|密钥|token|api[_-]?key|凭据|cookie|authorization)\s*[=:：].*$/ig,'已隐藏').replace(/(?:Bearer\s+|gh[pousr]_|sk-|github_pat_|AKIA)[\w+./=-]{8,}/gi,'已隐藏').slice(0,n):''
// Never shorten or mask a path into a different valid association.
const relative=p=>typeof p==='string'&&p===clean(p,4096)&&!/[\\:]/.test(p)&&p.split('/').every(s=>s&&!s.startsWith('.'))
// An explicit empty list means the whole snapshot. A missing list is invalid.
const scope=paths=>Array.isArray(paths)&&paths.every(relative)?[...new Set(paths)]:null
function minimal(rows,tree){
 if(!Array.isArray(rows)||rows.length>500)throw Error()
 return rows.map(row=>{
  if(!row||!clean(row.title)||!clean(row.id))throw Error()
  const b=row.binding,linked=scope(b?.paths)
  const binding=linked&&clean(b.id)&&clean(b.test)&&(!b.path||relative(b.path))?
   {id:clean(b.id),test:clean(b.test,512),paths:linked,path:b.path||'',waiting:false}:null
  const history=row.history.filter(h=>h&&!h.note&&h.ref?.worktree===tree&&['未通过','已验证','待补证','待确认'].includes(h.state)).slice(-15).map(h=>{
    const selected=scope(h.paths),paths=selected||[]
    const files=Object.fromEntries(paths.filter(p=>okHash(h.ref.files?.[p])).map(p=>[p,h.ref.files[p]]))
    const version=okHash(h.ref.snapshot)?h.ref.snapshot:''
    const generation=clean(h.generation),test=clean(h.test,512)
    const matches=binding?.id!==generation||(test===binding.test&&linked.length===paths.length&&linked.every(p=>Object.hasOwn(files,p)))
    const complete=h.ref.complete===true&&!!version&&!!selected&&Object.keys(files).length===paths.length&&matches
    return {at:clean(h.at,35),generation,runId:clean(h.runId,256),state:complete?h.state:'待补证',
     reason:complete?clean(h.reason,240):'缺少完整的受测版本记录，请重新验证。',test,paths,
     ref:{worktree:tree,snapshot:version,files,complete}}
  })
  return {id:clean(row.id),title:clean(row.title),at:clean(row.at,35),source:clean(row.source,50),
    skipReport:relative(row.skipReport)?row.skipReport:undefined,retired:row.retired?'此前已撤回。':'',binding,history}
 })
}
function associated(rows,file){
 return relative(file)&&/\.xml$/i.test(file)&&rows.some(r=>!r.retired&&r.binding?.path===file)?file:''
}
function archive(folder){
 const dir=path.join(folder,'review-history')
 const target=tree=>{if(!okHash(tree))throw Error();return path.join(dir,tree+'.json')}
 function directory(create=false){
  if(!fs.lstatSync(dir,{throwIfNoEntry:false})){if(!create)return false;fs.mkdirSync(dir,{recursive:true,mode:0o700})}
  if(!fs.lstatSync(dir).isDirectory())throw Error()
  return true
 }
 function regular(name){
  const st=fs.lstatSync(name,{throwIfNoEntry:false})
  if(st&&(!st.isFile()||st.nlink!==1))throw Error()
  return st
 }
 function get(tree){
  const name=target(tree)
  if(!directory())return null
  const st=regular(name)
  if(!st)return null
  if(st.size>limit)throw Error()
  if(Date.now()-st.mtimeMs>age){fs.unlinkSync(name);return null}
  const fd=fs.openSync(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  const data=Buffer.alloc(st.size)
  try{
   const actual=fs.fstatSync(fd)
   if(actual.dev!==st.dev||actual.ino!==st.ino||actual.nlink!==1||actual.size!==st.size)throw Error()
   for(let pos=0;pos<st.size;){
    const n=fs.readSync(fd,data,pos,st.size-pos,pos)
    if(!n)throw Error()
    pos+=n
   }
   if(fs.fstatSync(fd).ctimeMs!==st.ctimeMs)throw Error()
  }finally{fs.closeSync(fd)}
  const d=JSON.parse(data.toString('utf8'))
  if(d.schema!==1||d.worktree!==tree||!Number.isSafeInteger(d.saved)||d.saved<0||d.saved>Date.now())throw Error()
  if(Date.now()-d.saved>age){fs.unlinkSync(name);return null}
  const rows=minimal(d.rows,tree)
  return {saved:d.saved,rows,report:associated(rows,d.report)}
 }
 function save(tree,rows,report){
  const name=target(tree)
  const kept=minimal(rows,tree)
  const data=JSON.stringify({schema:1,worktree:tree,saved:Date.now(),rows:kept,report:associated(kept,report)})
  if(Buffer.byteLength(data)>limit)throw Error()
  directory(true)
  regular(name)
  const tmp=path.join(dir,randomUUID()+'.tmp')
  try{fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});fs.renameSync(tmp,name)}
  finally{try{fs.unlinkSync(tmp)}catch{}}
 }
 function clear(tree){
  const name=target(tree)
  if(directory()&&regular(name))fs.unlinkSync(name)
 }
 function prune(){
  if(!directory())return
  for(const name of fs.readdirSync(dir)){
   if(!/^[a-f0-9]{64}\.json$/.test(name))continue
   const file=path.join(dir,name),s=fs.lstatSync(file)
   if(s.isFile()&&s.nlink===1&&Date.now()-s.mtimeMs>age)fs.unlinkSync(file)
  }
 }
 return {get,save,clear,prune}
}
module.exports={archive}
