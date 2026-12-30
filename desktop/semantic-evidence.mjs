// Local, conservative evidence for decision tables. Only inspect methods
// attributed to this run by executedMethods. Names, comments and expected
// messages aren't proof. Unsupported helper/control flow stays unverified.
import {codeOnly,sourceRisks} from './decision-source.mjs'
import {buildRules} from './business-rules.mjs'
const operations={
 reserve:/\b(?:placeOnHold|reserve|canReserve|mayReserve|requestHold|book)\s*\(/i,
 borrow:/\b(?:borrow|checkOut|canBorrow)\s*\(/i,
 return:/\b(?:returnBook|returnLoan)\s*\(/i,renew:/\b(?:renew|canRenew)\s*\(/i,
 cancel:/\b(?:cancel(?:Hold|Reservation|Order)?|canCancel|revoke)\s*\(/i,
 approve:/\b(?:approve|canApprove)\s*\(/i,submit:/\b(?:submit|canSubmit)\s*\(/i,
 refund:/\b(?:refund|canRefund)\s*\(/i,edit:/\b(?:edit|canEdit|update)\s*\(/i,
 export:/\b(?:export|canExport)\s*\(/i,delete:/\b(?:delete|canDelete)\s*\(/i,
 view:/\b(?:view|canView)\s*\(/i,pay:/\b(?:pay|canPay)\s*\(/i
}
const roles={
 regular:/\b(?:regular|standard|ordinary)(?:User|Patron|Reader|Member)?\b/i,
 researcher:/\b(?:researcher|research)(?:User|Patron|Reader|Member)?\b/i,
 admin:/\b(?:admin|administrator|manager)\b/i,member:/\b(?:premium|premiumMember)\b/i,
 owner:/\b(?:owner|self|requester|creator)\b/i,other:/\b(?:otherUser|nonOwner|otherReader|stranger|otherPatron)\b/i
}
const statusChecks={cancelled:'cancelled|canceled|revoked',approved:'approved',pending:'pending',paid:'paid',
 refunded:'refunded',returned:'returned',rejected:'rejected',expired:'expired',submitted:'submitted',completed:'completed'}
function split(input){
 let n=0,i=0,out=[]
 for(let p=0;p<input.length;p++){
  const c=input[p]
  if('([{'.includes(c))n++
  if(')]}'.includes(c)&&--n<0)return []
  if(c===','&&!n){out.push(input.slice(i,p).trim());i=p+1}
 }
 if(n)return []
 if(i||input.trim())out.push(input.slice(i).trim())
 return out
}
function callArgs(expr,re){
 const m=expr.match(re)
 if(!m)return
 let n=1
 const start=m.index+m[0].length
 for(let p=start;p<expr.length;p++){
  if(expr[p]==='(')n++
  if(expr[p]===')'&&!--n)return split(expr.slice(start,p))
 }
}
function sizeOf(expr){
 if(!expr)return
 if(/^(?:0|[1-9]\d{0,3})$/.test(expr))return Number(expr)
 const literal=expr.match(/^(?:Set|List|Arrays)\.(?:of|asList)\((.*)\)$/s)
 if(literal){
  const items=split(literal[1])
  if(!items.length&&literal[1].trim())return
  if(items.length>50)return
  if(expr.startsWith('Set.')&&items.some(x=>!x))return
  return items.length
 }
 if(/^Collections\.empty(?:Set|List)\(\)$/.test(expr))return 0
 const range=expr.match(/(?:Int|Long)Stream\.range(Closed)?\((\d{1,4}),(\d{1,4})\)/)
 if(range&&!/\.(?:filter|limit|skip|distinct|flatMap)\(/.test(expr))return Math.max(0,+range[3]-Number(range[2])+Number(!!range[1]))
}
function facts(expr,assertion){
 const src=expr.replace(/\s+/g,'')
 const found=Object.keys(roles).filter(k=>roles[k].test(expr.replace(/\bnew\s+/g,'')))
 const a=Object.keys(operations).filter(k=>operations[k].test(expr))
 if(found.length>1||a.length!==1)return
 const subject=/\b(?:restricted|restrictedBook)\b/i.test(expr)?'restricted':/\b(?:circulating|ordinaryBook)\b/i.test(expr)?'ordinary':null
 const params=callArgs(src,/\b(?:placeOnHold|reserve)\(/)
 const duration=/\b(?:openEnded|indefinite|unlimited)\b/i.test(expr)?'open':
   /\b(?:closeEnded|closedEnded|limited|fixedTerm)\b/i.test(expr)?'limited':null
 const create=callArgs(src,/\b(?:create|createPatron|patron|newPatron)\(/)
 let quota,debt,scope
 const setup=src.match(/\b(?:withHolds|withReservations|holdCount|existingHolds|reservedCount|reservationCount|holds|reservations)\((\d{1,4})\)/i)
 if(setup)quota=Number(setup[1])
 const overdue=src.match(/\b(?:withOverdue|overdue|overdueCount|overdues|overdueCheckouts)\((\d{1,4})\)/i)
 if(overdue)debt=Number(overdue[1])
 if(create?.length===4&&/Patron(Type|Factory)/.test(src)){
  quota??=sizeOf(create[2])
  const map=callArgs(create[3],/\b(?:Map\.of|Collections\.singletonMap)\(/)
  if(map?.length===2){
   debt??=sizeOf(map[1])
   const book=callArgs(params?.[0]||'',/(?:newAvailableBook|availableBook|book)\(/)
   const branch=book?.length===4?book[2]:null
   if(branch&&/^\w+$/.test(branch)&&/^\w+$/.test(map[0])&&map[0]===branch)scope='same'
  }else if(map?.length===0)debt=0
 }
 if(!scope&&/\b(?:otherBranch|differentBranch|anotherBranch)\b/i.test(expr)&&/\b(?:branch|localBranch|currentBranch)\b/i.test(expr))scope='other'
 if(!scope&&/\b(?:sameBranch|currentBranch|localBranch)\b/i.test(expr))scope='same'
 const statuses=Object.keys(statusChecks).filter(k=>new RegExp('\\b(?:'+statusChecks[k]+')\\b','i').test(expr))
 return {role:found[0],action:a[0],subject,duration,quota,debt,scope,status:statuses.length===1?statuses[0]:null,...assertion}
}
// Expand single-assignment local values only within one straight-line method.
// Ambiguous aliases, nested control flow and excessive expansion are ignored.
export function observations(body){
 if(typeof body!=='string'||body.length>24576)return []
 let s=codeOnly(body).trim()
 if(s.includes('{'))s=s.slice(s.indexOf('{')+1,s.lastIndexOf('}'))
 if(/[{}]|\b(?:if|else|switch|case|throw|return|while|try|catch|assume\w*|for|mock|when|verify|doReturn|assertThrows)\b|->|\?/.test(s))return []
 const vars=new Map(),rows=[]
 for(const row of s.split(';').map(r=>r.trim()).filter(Boolean)){
  const decl=row.match(/^(?:final\s+)?(?:[\w.,<>?\[\] ]+\s+)?(\w+)\s*=\s*(?!=)([\s\S]+)$/)
  const test=row.match(/^(?:(?:org\.junit\.jupiter\.api\.)?Assertions?\.)?assert(True|False|Equals)\s*\(([\s\S]*)\)$/)
  if(!test&&!decl)return []
  let count=0
  const expanded=(decl?.[2]||test[2]).replace(/(?<![.\w])\w+\b/g,k=>{
   if(!vars.has(k)||++count>20)return k
   return vars.get(k)
  })
  if(count>20||expanded.length>16384||vars.size>48)return []
  if(decl){
   if(vars.has(decl[1]))return []
   vars.set(decl[1],expanded)
   continue
  }
  const args=split(expanded)
  const equals=test[1]==='Equals'
  if(args.length!==(equals?2:1)||equals&&!/^(true|false)$/.test(args[0]))continue
  const expr=args.at(-1)
  if(/[!&|=]|\b(?:true|false)\s*\?/.test(expr))continue
  const notice=/\b\w*(?:LimitReached|MaximumNumber\w*Reached|QuotaReached|LimitNotification|FullNotice|LimitNotice)\w*\s*\(/i.test(expr)
  const yes=/\.(?:isRight|isSuccess|isAllowed|isApproved|isDefined|isPresent|isAccepted|isGranted)\s*\(\s*\)\s*$/.test(expr)
  const no=/\.(?:isLeft|isFailure|isDenied|isRejected|isForbidden|isEmpty)\s*\(\s*\)\s*$/.test(expr)
  if(!yes&&!no&&!/\bcan[A-Z]\w*\([^()]*\)$/.test(expr))continue
  if(!notice&&/\.(?:isPresent|isDefined|isEmpty)\s*\(\s*\)\s*$/.test(expr))continue
  const truth=equals?args[0]==='true':test[1]==='True'
  const fact=facts(expr,{notice,expected:truth!==no?'allow':'deny'})
  if(fact)rows.push(fact)
 }
 return rows
}
function supports(r,f){
 if(r.action!==f.action||r.role&&r.role!==f.role)return false
 if((r.kind==='notification')!==f.notice)return false
 if(r.subject==='restricted'&&f.subject!=='restricted'||r.subject==='ordinary'&&f.subject!=='ordinary')return false
 if(r.duration&&r.duration!==f.duration||r.status&&r.status!==f.status)return false
 if(r.kind==='overdue'&&(r.count!==f.debt||r.scope&&f.scope!==r.scope))return false
 if(['quota','notification'].includes(r.kind)&&r.count!==f.quota)return false
 if(r.quotaCount!=null&&r.quotaCount!==f.quota)return false
 if(r.kind==='repeat'&&!f.status)return false
 return true
}
export function checkDecisions(rules,methods,risks=[]){
 const observationsByName=methods.flatMap(m=>observations(m.body).map(f=>({...f,name:m.name})))
 return rules.map(rule=>{
  const {kind,role,title,combo,hint}=rule
  const risk=risks.find(x=>x.kind===kind&&(!x.role||x.role===role))
  const candidates=observationsByName.filter(f=>supports(rule,f))
  const same=candidates.filter(f=>f.expected===rule.expected)
  const mismatch=rule.expected!=='review'&&candidates.some(f=>f.expected!==rule.expected)
  const state=mismatch?'conflict':same.length?'evidence':rule.expected==='review'?'unknown':'missing'
  const reason=mismatch?'存在方向相反的断言，请核对前提和预期。':same.length?'同一已通过方法里找到条件、动作和结果断言。仅作本次场景依据。':
   state==='unknown'?'缺少明确预期，不推定允许或拒绝。':'未定位到同一方法中的完整条件、动作和结果，间接写法需核对。'
  return {title,state,names:[...new Set((mismatch?candidates:same).map(f=>f.name))],reason,semantic:true,
   derived:!!combo,hint,...(risk?{risk}:{})}
 })
}
export async function semanticReview(text,methods,project,state){
 const rules=buildRules(text)
 if(!rules.length)return null
 const risks=await sourceRisks(rules,project,state)
 return {rows:checkDecisions(rules,methods,risks),risks}
}
