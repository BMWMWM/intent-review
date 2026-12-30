// Automatic runs are scheduled only for an explicitly approved script.
// A stale / interrupted turn never becomes proof of success.
export function turnKey(e){
 return JSON.stringify([e.source,e.sessionId||'',e.taskId||''])
}
export function observeTurn(map,e){
 if(e.source==='manual'||!['prompt','stop','error'].includes(e.type))return
 const key=turnKey(e),v=map.get(key)||{source:e.source}
 if(e.type==='prompt'){
  // Some clients omit a turn ID. Start a new record after a previous reply.
  if(!e.taskId&&v.prompt){delete v.stop;delete v.error}
  v.prompt=e.at
 }else if(e.type==='stop'){v.stop=e.at}
 else v.error=e.at
 map.delete(key);map.set(key,v)
 if(map.size>100)map.delete(map.keys().next().value)
}
export function pendingTurn(map){
 return Array.from(map.values()).some(t=>t.prompt&&!t.stop&&!t.error)
}
export function evaluateReport(report,run){
 if(!run.confirmedVersion||!run.complete||!run.snapshot)return '运行前后版本不一致或缺少新回执'
 if(report.conflict)return '报告汇总与明细不符'
 if(run.exitCode!==0&&!report.cases.some(t=>['未通过','执行错误'].includes(t.state)))return '测试进程未成功，报告未说明失败原因'
 return ''
}
export function armAll(rows,assignments,project,report,makeId,time,snapshot){
 const list=[],used=new Set(),assigned=new Set(),skipped=[]
 if(!project?.complete||!project.snapshot||!report||!report.path||report.conflict)throw Error('快照或报告不完整，请刷新后再试。')
 for(const [id,name] of assignments){
   const row=rows.find(x=>x.id===id&&!x.retired)
   if(!row||assigned.has(id))throw Error('要求已变化，请重新匹配。')
   assigned.add(id)
   if(!name){
    if(row.binding?.path===report.path)skipped.push(row)
    continue
   }
   const candidates=report.cases.filter(c=>c.name===name)
   if(!row||candidates.length!==1||!candidates[0].eligible)throw Error('用例或要求已变化，请重新匹配。')
   if(used.has(name))throw Error('多条要求选择了同一用例，请分别核实或暂不关联。')
   used.add(name)
   const same=row.binding?.test===name&&row.binding.path===report.path
   const paths=same?row.binding.paths:[]
   if(paths.some(p=>!Object.hasOwn(project.files,p)))throw Error('影响文件已变化，请单独重新登记。')
   const baseline={ref:snapshot(project,paths),time,hash:report.hash,mtimeMs:report.mtimeMs}
   list.push([row,{id:same?row.binding.id:makeId(),test:name,paths,path:report.path,waiting:true,baseline}])
 }
 if(!list.length)throw Error('请至少选择一个需要核对的用例。')
 if(rows.some(r=>!r.retired&&!assigned.has(r.id)&&r.binding?.path===report.path&&used.has(r.binding.test)))throw Error('用例已关联其他要求。')
 for(const row of skipped)row.binding=null
 for(const [row,value] of list)row.binding=value
 return list.length
}
export function eligibleForRun(requirements,reportPath){
 if(!reportPath)return []
 const eligible=requirements.filter(r=>!r.retired&&r.binding&&r.binding.path===reportPath)
 const names=new Set(),ambiguous=new Set()
 for(const {binding:{test}} of eligible){if(names.has(test))ambiguous.add(test);names.add(test)}
 return eligible.filter(r=>!ambiguous.has(r.binding.test))
}
export function autoDelay({pending,ended}){
 return pending?15000:ended?2200:6500
}
