// Depth is the shortest resolved static route from a test call. It does
// not establish execution and cannot substitute for measured outcomes.
export function indirectOneSided(candidate,row){
 return candidate.depth>=2&&Boolean(row?.hits.length)&&Boolean(row.yes.length)!==Boolean(row.no.length)
}

// This module only ranks measured evidence. It never issues a change:
// the native selector still requires a live handle and bound JVM profile.
export function evidenceFor(candidates,profiles,program,request){
 if(!Array.isArray(profiles)||profiles.length>candidates.length)throw Error()
 const known=new Set(candidates.map(c=>c.id)),byId=new Map(),size=program.cases.length
 for(const profile of profiles){
  if(!profile||byId.has(profile.id)||!known.has(profile.id))throw Error()
  for(const field of ['hits','yes','no']){
   const indexes=profile[field]
   if(!Array.isArray(indexes)||new Set(indexes).size!==indexes.length||
      !indexes.every(n=>Number.isInteger(n)&&n>=1&&n<=size&&profile.hits.includes(n)))throw Error()
  }
  if((profile.yes.length||profile.no.length)&&profile.hits.some(n=>!profile.yes.includes(n)&&!profile.no.includes(n)))throw Error()
  byId.set(profile.id,profile)
 }
 const eligible=[],omitted=[]
 let reached=0,irrelevant=0
 const text=request?.text||''
 const getYears=s=>[...s.matchAll(/(?<!\d)(\d{4})(?=\s*年|-\d\d-)/g)].map(m=>Number(m[1]))
 const years=getYears(text),inDateScope=/日历|排班|值班|到期|假日|工作日|日期|时间/.test(text)&&!/历史|往年|任意年份|所有年份/.test(text)
 const wholePercent=/(?:整(?:数)?百分数|整数百分比|百分(?:数|比).{0,8}(?:为整数|只允许整数))/.test(text)&&
  !/(?:舍入|四舍五入|截断|小数位|位小数|末尾|补零|保留|显示精度|小数百分)/.test(text)
 for(const c of candidates){
  const profile=byId.get(c.id)
  let reason=''
  if(!profile)reason='未能定位'
  else if(!profile.hits.length)reason='断言未执行到'
  else{
   reached++
   // Exclude only distant one-sided calendar checks. A nearby year or
   // a second observed direction keeps the candidate eligible.
   if(inDateScope&&Number.isInteger(c.year)&&!profile.yes.length!==!profile.no.length&&years.every(y=>Math.abs(c.year-y)>5)&&
     profile.hits.every(i=>{
      const inputYears=getYears(program.cases[i-1].scenario)
      return inputYears.length&&inputYears.every(y=>Math.abs(c.year-y)>5)
     })){
    irrelevant++
    reason='年份边界远离本轮需求与实际输入'
   }else if((c.kind==='scale'||c.kind==='rounding')&&wholePercent&&profile.hits.every(i=>{
    const row=program.cases[i-1]
    return row.type==='BigDecimal'&&row.ignoreScale===true&&/百分|%/.test(row.scenario)&&
     !/小数位|位小数|精度|补零|舍入|截断/.test(row.expected)
   })){
    irrelevant++
    reason='本轮只比较整数百分数换算的数值'
   }
  }
  if(reason)omitted.push({file:c.file,method:c.method,line:c.line,label:c.label,reason})
  else eligible.push(c)
 }
 return {eligible,byId,summary:{candidates:candidates.length,mapped:profiles.length,reached,
  notReached:profiles.length-reached,unmapped:candidates.length-profiles.length,irrelevant,omitted}}
}

// Branch direction is observed locally. External hints are controlled prose
// plus plan ordinals, never source, comparison expressions, or output values.
export function pathHints(candidates,byId,program){
 const seen=new Set(),result=[]
 for(const c of candidates){
  const row=byId.get(c.id)
  if(!row?.hits.length)continue
  const direction=row.yes.length&&!row.no.length?'只走过条件成立的路径，可核对不成立的一侧。':
   row.no.length&&!row.yes.length?'只走过条件不成立的路径，可核对成立的一侧。':''
  const key=[c.kind,c.method,direction].join('|')
  if(seen.has(key))continue
  seen.add(key)
  result.push({label:c.label,method:c.method,hint:(direction+(c.hint||'')).slice(0,120),
   plans:[...new Set(row.hits.map(n=>program.cases[n-1].planIndex+1))]})
 }
 return result
}
