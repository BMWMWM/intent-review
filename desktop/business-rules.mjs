// A small decision-table compiler. Only closed vocabulary and bounded integers
// reach a hint. A necessary condition is not sufficient proof of permission.
const roles={
 regular:[/普通(?:读者|用户|会员|客户|员工|人)|\b(?:regular|ordinary|standard)\b/,'普通用户'],
 researcher:[/研究员|研究人(?:员|士)|科研人员|研究型读者|\bresearchers?\b/,'研究员'],
 admin:[/管理员|主管|\b(?:admin(?:istrator)?s?|managers?)\b/,'管理员'],
 member:[/高级会员|付费会员|\bpremium members?\b/,'高级会员'],
 owner:[/本人|本人的|发起人|创建者|申请人|所有者|自己|\b(?:owners?|requesters?|creators?)\b/,'本人'],
 other:[/他人|其他人|别人|非本人|非所有者|\b(?:other users?|non-owners?|someone else)\b/,'非本人'],
}
const actions={
 cancel:[/撤回|撤销|取消|\b(?:cancel|be cancell?ed)\b/,'取消'],refund:[/退[款费]|\brefund\b/,'退款'],
 approve:[/审批|审核|批准|\bapprove\b/,'审批'],pay:[/付款|支付|\bpay\b/,'支付'],
 delete:[/删除|\bdelete\b/,'删除'],edit:[/编辑|修改|\b(?:edit|modify)\b/,'修改'],
 export:[/导出|\bexport\b/,'导出'],view:[/查看|浏览|\b(?:view|read)\b/,'查看'],
 submit:[/提交|\bsubmit\b/,'提交'],renew:[/续借|\brenew\b/,'续借'],
 return:[/归还|还书|\breturn\b/,'归还'],borrow:[/借出|借书|借阅|\b(?:borrow|check out)\b/,'借阅'],
 reserve:[/预约|预订|\b(?:reserve|reservations?|holds?|bookings?)\b/,'预约'],
}
const statuses={
 cancelled:[/已(?:经)?(?:被)?(?:取消|撤销)|(?:取消|撤销)后|\bcancell?ed\b/,'已取消'],
 approved:[/审批通过|审核通过|已(?:经)?(?:审核|审批|批准)(?!中|失败|未通过)|\bapproved\b/,'已批准'],
 pending:[/待(?:审|处理|确认)|\bpending\b/,'待处理'],
 rejected:[/已(?:经)?(?:拒绝|驳回)|\brejected\b/,'已拒绝'],
 paid:[/已(?:经)?(?:付款|支付)|支付成功|\bpaid\b/,'已支付'],
 refunded:[/已(?:经)?退款|退款成功|\brefunded\b/,'已退款'],
 expired:[/已(?:经)?过期|过期后|\bexpired\b/,'已过期'],
 submitted:[/已(?:经)?提交|提交后|\bsubmitted\b/,'已提交'],
 completed:[/已(?:经)?(?:完成|结束)|\bcompleted\b/,'已完成'],
 returned:[/已(?:经)?归还|\breturned\b/,'已归还'],
}
const subjects={
 restricted:[/限制(?:流通|类|借阅|级|书|图书)|受限(?:制)?(?:书|图书|类)|\brestricted\b/,'限制流通的书'],
 ordinary:[/流通(?:书|图书|类)|普通(?:书|图书)|\bcirculating\b/,'流通书'],
 order:[/订单|\borders?\b/,'订单'],request:[/申请单|申请表|\brequests?\b/,'申请'],
}
const first=(table,s)=>Object.keys(table).find(k=>table[k][0].test(s))
const overdue=/逾期|超期|过期未还|\boverdue\b/
const local=/本馆|该馆|同一(?:个)?(?:分馆|馆)|所在分馆|申请.{0,7}分馆|当前分馆|\b(?:same|current|this|requesting) branch\b/
const foreign=/其他分馆|其他馆|别的分馆|别馆|异馆|外馆|\b(?:other|another|different) branch(?:es)?\b/
const both=/全部|所有|无论|不论|一律|任何|不分|不管|一概|哪类|\b(?:all|every|everyone|regardless)\b/
const below=/不拦截|不阻止|不限制|不受影响|不算|不计入|不影响|\b(?:do(?:es)? not count|not blocked|not counted)\b/
const positive=/允许|可以|只能限时|能(?:够)?(?:再|继续)?(?:预|借|提交|取消|退|申请|审|编辑)|可(?:以|正常|继续|预|借|办|提交|退|撤|审|限|无限)|仍可|放行|\b(?:can|may|allowed|permitted)\b/
const negative=/不能|不得|不许|不准|不可|禁止|拒绝|不允许|不应该?|拦截|无法|不再(?:能|可|允许)|\b(?:cannot|must not|should not|can['’]t|may not|not allowed|forbidden|denied|blocked|prohibited)\b/
const exclusive=/只有|仅限|仅允许|只允许|仅能由|只能由|\bonly\b/
const quota=/最多|上限|至多|不超过|不得超过|不能超过|限额|\b(?:at most|up to|limit|maximum|no more than)\b/
const exempt=/不受.{0,14}(?:上限|限额|额度|数量限制|本数限制)|不限制(?:预约|借阅|申请)?(?:数量|本数)|不设上限|没有.{0,6}上限|无上限|不限(?:预约|借阅)?(?:数量|本数)|豁免.{0,6}(?:上限|限额)|\b(?:exempt|unlimited|no limit)\b/
const otherwise=/除非|视情况|除了|例外情况|取决于|可能|尚未确定|建议|待确认|不限于|特例|另行规定|\b(?:unless|except|maybe|might|depending)\b/
const again=/重复|再次|二次|多次|不得再|不能再|\bagain\b|\btwice\b/
const limits=/^(?:0|[1-9]\d{0,3})$/
const unit=/\d\s*(?:本|册|笔|件|单|条|次|个|项)|\b(?:books?|items?|holds?|loans?|reservations?|orders?|requests?)\b/
const one=['零','一','二','三','四','五','六','七','八','九','十']
function numeric(s){
 return s.replace(/([一二三四五六七八九十两])(?=本|册|笔|件|条|次|个|项)/g,
  (x,c,i)=>/[一二三四五六七八九十百千万]/.test(s[i-1]||'')?x:String(c==='两'?2:one.indexOf(c)))
}
function actor(s){
 const names=Object.keys(roles).filter(k=>roles[k][0].test(s))
 if(names.includes('other')&&names.includes('owner')&&/非本人|非所有者|non-owner/.test(s))return ['other']
 return names
}
function actionOf(s){
 const clean=s.replace(/已(?:经)?(?:被)?(?:提交|取消|撤销|退款|付款|支付|审批|审核|批准|归还)|待(?:审批|审核|付款|支付)|审批通过|审核通过|(?:支付|退款)成功|(?:提交|取消|撤销)后/g,'')
 // In "pending approval orders may be edited" the action is edit.
 const op=negative.exec(clean)||positive.exec(clean)
 const verb=op&&first(actions,clean.slice(op.index+op[0].length))
 return verb||first(actions,clean)
}
function label(r){
 const actor=r.role==='regular'&&['reserve','borrow','return','renew'].includes(r.action)?'普通读者':r.role?roles[r.role][1]:''
 if(r.kind==='notification'){
  const nth='第'+r.limit+(r.action==='reserve'||r.action==='borrow'?'本':'项')
  const event=actions[r.action][1]+nth+'成功后'
  const title=actor+'，'+event+'，'+(r.expected==='deny'?'不应':'应')+'发送已满提醒'
  const hint=r.expected==='deny'?'请核对不受上限限制的'+actor+event+'是否错误收到已满提醒。直接检查提醒是否存在。':
   '请核对'+actor+event+'是否收到已满提醒。直接检查提醒是否存在。'
  return {...r,title,hint}
 }
 const status=r.status?statuses[r.status]?.[1]:''
 const subject=subjects[r.subject]?.[1]||''
 const duration=r.duration==='open'?'无限期':r.duration==='limited'?'限时':''
 const scope=r.scope==='same'?'本馆':r.scope==='other'?'其他分馆':''
 const amount=r.kind==='quota'?r.count:r.quotaCount
 const held=amount==null?'':'已有'+amount+'项'+actions[r.action][1]
 const debt=r.kind==='overdue'?scope+'逾期'+r.count+'项':''
 const verb=(r.kind==='repeat'?'再次':'')+duration+actions[r.action][1]+(r.action==='cancel'&&r.subject==='reservation'?'预约':subject)
 const result=r.expected==='allow'?'允许':r.expected==='deny'?'拒绝':'核对是否允许'
 const title=[actor,status,held,debt,result+verb].filter(Boolean).join('，')
 for(const key of Object.keys(r))if(r[key]===undefined)delete r[key]
 return {...r,title,hint:'其余条件均满足时，'+title+'。'}
}
function rowsFor(parts,action){
 const rows=[],exceptions=[]
 let previous,priorRole,cap,scope,previousDebt
 function add(r){if(rows.length<64)rows.push(r)}
 for(const s of parts){
  if(otherwise.test(s)||/^(?:现在|目前|之前|原来|现状|currently)/.test(s))continue
  if(/上限|限额|配额/.test(s)&&exclusive.test(s)&&!unit.test(s))continue
  const found=actor(s)
  if(found.length>1&&!/和|及|或|与|、|都|\b(?:and|or|both)\b/.test(s))continue
  const subject=first(subjects,s)||(action==='cancel'&&/预约|\b(?:hold|reservation)/.test(s)?'reservation':undefined)
  const duration=/无限期|无期限|不设期限|\b(?:open[- ]ended|indefinite(?:ly)?)\b/.test(s)?'open':
   /(?<!上)限时|限期|定期|有期限|\b(?:time[- ]limited|fixed[- ]term)\b/.test(s)?'limited':undefined
  const status=first(statuses,s)
  const n=s.match(/\d+/g)||[]
  if(n.length>1||n.length&&!limits.test(n[0])||/\d[.．]\d|[-负]\s*\d|\d\s*(?:元|天|小时|%)/.test(s))continue
  const number=n.length?Number(n[0]):undefined
  const count=number==null?undefined:/第\s*\d|\d(?:st|nd|rd|th)\b/.test(s)?number-1:number
  if(count<0)continue
  const expectation=below.test(s)?'allow':negative.test(s)?'deny':positive.test(s)?'allow':undefined
  const expected=expectation==='allow'&&status&&exclusive.test(s)?'review':expectation
  // A constraint on the exported contents does not ban the export itself.
  if(/(?:不能|不得|不许|禁止|不允许|不能再)(?:丢失|漏掉|缺少|遗漏|截断|显示|为空|包含|改变|影响|超过原)|must not (?:lose|contain|omit|truncate)/.test(s))continue
  const common={action,...(subject?{subject}:{}),...(duration?{duration}:{}),...(status?{status}:{})}
  const roleOnly=found.length===1?found[0]:undefined
  const all=both.test(s)||found.length>1
  const inherited=all?undefined:priorRole
  const scoped=foreign.test(s)?'other':local.test(s)?'same':undefined
  const followDebt=previousDebt&&(scoped||number!=null&&expected==='allow'&&!quota.test(s)&&!exempt.test(s)&&!/第/.test(s))
  if(overdue.test(s)||followDebt){
   if(/不超过|至多|以下|小于|少于|不足|at most|fewer than|less than/.test(s))continue
   const branch=scoped||scope
   const recognized=found.length?found:all?[undefined]:followDebt?previousDebt.actors:[inherited]
   const guard=expected==='deny'||branch!=='other'&&/达到|以上|及以上|至少|满|超过|已有|at least|or more|more than/.test(s)
   const bound=count==null?undefined:count+(/超过|多于|大于|more than|over \d/.test(s)?1:0)
   if(branch==='other'&&below.test(s)&&previousDebt){
    for(const role of recognized)add({kind:'overdue',action,role,scope:'other',limit:previousDebt.limit,count:count??previousDebt.limit,expected:'allow',combo:true})
   }else if(count!=null&&expected==='allow'&&previousDebt){
    for(const role of recognized)add({kind:'overdue',action,role,scope:branch,count,limit:previousDebt.limit,expected})
   }else if(bound!=null&&guard){
    previousDebt={limit:bound,actors:recognized,scope:branch,universal:all}
    if(!expected)previousDebt.awaiting=true
    else if(expected==='deny')for(const role of recognized)add({kind:'overdue',action,role,scope:branch,count:bound,limit:bound,expected,universal:all})
   }
   if(scoped==='same')scope='same'
   if(previousDebt?.awaiting&&expected==='deny'&&count==null){
    for(const role of recognized)add({kind:'overdue',action,role,scope:branch,count:previousDebt.limit,limit:previousDebt.limit,expected,universal:all})
    previousDebt.actors=recognized
    previousDebt.awaiting=false
   }
   continue
  }
  if(previousDebt?.awaiting&&expected==='deny'){
   previousDebt.actors=found.length?found:all?[undefined]:previousDebt.actors
   for(const role of previousDebt.actors)add({kind:'overdue',action,role,scope:previousDebt.scope,count:previousDebt.limit,limit:previousDebt.limit,expected,universal:all||previousDebt.universal})
   previousDebt.awaiting=false
   continue
  }
  if(exempt.test(s)&&roleOnly){
   exceptions.push({action,role:roleOnly,count})
   priorRole=roleOnly
   continue
  }
  if(count!=null&&unit.test(s)&&quota.test(s)&&!exempt.test(s)){
   cap=count
   previousDebt=null
   for(const role of found.length?found:[inherited])add({kind:'quota',action,role,limit:cap,count:cap,expected:'deny'})
   priorRole=roleOnly||inherited
   continue
  }
  if(count!=null&&unit.test(s)&&expected&&(/第|达到|刚好|已经|已有|满|\d(?:th|st|nd|rd)\b/.test(s)||cap!=null)){
   for(const role of found.length?found:[inherited])add({kind:'quota',action,role,count,limit:cap,expected})
   continue
  }
  if(!expected&&!exclusive.test(s))continue
  const repeat=again.test(s)
  const ownership=found.includes('owner')||found.includes('other')
  if(ownership&&exclusive.test(s)&&found.includes('owner')&&expected!=='deny'){
   add({...common,kind:'owner',role:'other',expected:'deny',combo:true})
   add({...common,kind:'owner',role:'owner',expected:'review'})
   continue
  }
  if((status||repeat)&&expected){
   previous={...common,kind:repeat?'repeat':'state'}
   for(const role of found.length?found:[undefined])add({...previous,role,expected})
   continue
  }
  if(!expected)continue
  if(!found.length&&subject!=='restricted'&&subject!=='ordinary'&&!duration)continue
  const inheritedAccess=found.length&&!subject&&!duration&&!actionOf(s)&&previous
  const rule={...(inheritedAccess?previous:common),kind:inheritedAccess?previous.kind:ownership?'owner':'access',expected}
  previous=rule
  for(const role of found.length?found:[inherited]){
   if(exclusive.test(s)&&expected==='allow'){
    // 'Only an administrator' excludes a regular user but does not grant all
    // administrators the action irrespective of status or other constraints.
    add({...rule,role,expected:'review'})
    if(role==='admin')add({...rule,role:'regular',expected:'deny',combo:true})
   }else add({...rule,role})
  }
  if(roleOnly)priorRole=roleOnly
 }
 for(const x of exceptions){
  const boundary=x.count??cap
  if(boundary!=null)add({...x,kind:'quota',count:boundary,limit:boundary,expected:'allow',combo:true})
 }
 return rows
}

// An exemption concerns the side effect only if the user explicitly makes
// reaching a personal limit the trigger. Never invent notifications from a cap.
function notifications(text,rows){
 if(!/(?:提醒|提示|通知|告知|消息|警告|\b(?:notify|notifications?|alerts?|warn(?:ing)?)\b)/.test(text))return []
 const trigger=/(?:达到|已达|用完|触及|碰到|占满|用尽|到达)\s*(?:了|本人|其|自己|的|各自|个人|该读者|用户|读者|自身|预约|持有|数量|可用|借阅|实际|适用|专属|设置|给定|额度){0,8}(?:上限|限额|配额)|reach(?:es|ing)? (?:the |their |a |reader.s |patron.s |personal |own |hold |reservation )*limit/
 const only=/(?:只有|仅(?:当|在|限)|只(?:有|在|当)|才(?:会|能|应|可|需要)?(?:发|提|通|告|给|显|出|推|产)|\bonly (?:if|when|upon|on)\b)/
 const notice=/提醒|提示|通知|告知|消息|警告|\b(?:notify|notifications?|alerts?|warn(?:ing)?)\b/
 const terms=text.split(/[。!;\n]|\.(?=\s|$)/).filter(t=>notice.test(t))
 if(terms.some(t=>/不得|禁止|无需|不需|不要|不能|不再|不应|不用|避免|从不|未达|不必|\b(?:never|not|without)\b/.test(t)))return []
 if(!terms.some(t=>only.test(t)&&trigger.test(t)))return []
 const caps=rows.filter(r=>r.kind==='quota'&&r.expected==='deny'&&r.count===r.limit&&r.limit>0&&r.role)
 if(caps.length!==1)return []
 const cap=caps[0]
 const exemptions=rows.filter(r=>r.kind==='quota'&&r.role&&r.role!==cap.role&&r.combo&&
  r.limit===cap.limit&&r.expected==='allow')
 const rule=(role,expected)=>({kind:'notification',role,action:cap.action,limit:cap.limit,count:cap.limit-1,expected,combo:true})
 return [...exemptions.map(x=>rule(x.role,'deny')),rule(cap.role,'allow')]
}

function complete(raw,text){
 const rows=new Map()
 function keep(input){
  const {universal,...r}=input
  const key=[r.kind,r.role,r.action,r.subject,r.status,r.scope,r.duration,r.count,r.quotaCount].join('|')
  const saved=rows.get(key)
  if(saved){
   if(saved.expected!==r.expected&&r.expected!=='review')saved.expected='review'
   return
  }
  rows.set(key,r)
 }
 for(const r of raw)keep(r)
 const firstPass=[...rows.values()]
 for(const r of firstPass){
  if(r.kind==='quota'&&r.limit!=null&&firstPass.some(x=>x!==r&&x.kind===r.kind&&x.role===r.role&&x.limit!=null&&r.limit!==x.limit)){
   r.expected='review'
  }
  if(r.expected!=='deny')continue
  if(['quota','overdue'].includes(r.kind)&&r.count>0&&r.count===r.limit)
   keep({...r,count:r.count-1,combo:true,expected:'review'})
  if(r.kind==='overdue'&&r.scope!=='other'){
   for(const allow of firstPass){
    if(!allow.role||allow.expected!=='allow'||!['quota','access'].includes(allow.kind))continue
    if(r.role!==allow.role&&(r.role||!raw.some(x=>x.kind==='overdue'&&x.limit===r.limit&&x.universal)))continue
    const extra=allow.kind==='quota'?{quotaCount:allow.count}:{subject:allow.subject,duration:allow.duration}
    keep({...r,...extra,role:allow.role,combo:true})
   }
  }
  if(r.kind==='state'&&!r.role)for(const allow of firstPass){
   if(!allow.role||allow.expected!=='allow'||allow.kind!=='access'||allow.subject&&allow.subject!==r.subject)continue
   keep({...r,role:allow.role,combo:true})
  }
  if(r.kind==='repeat'&&!r.role&&firstPass.some(x=>x.kind==='owner'&&x.role==='owner'))
   keep({...r,role:'owner',combo:true})
 }
 return [...notifications(text,firstPass),...rows.values()].slice(0,16).map(label)
}

export function buildRules(text){
 if(typeof text!=='string'||!text.trim()||text.length>=4200||/[?？]|只读|仅讨论|仅分析|只解释|不要修改|先不改|什么意思|怎么看|如何|为什么|是否|\bread[- ]only\b/i.test(text))return []
 const raw=numeric(text.normalize('NFKC').toLowerCase().replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g,'').replace(/^\s*>.*$/gm,''))
 if(/禁止修改|禁止测试|不允许修改|不要改|不动文件|\b(?:why|whether|should we|what if|how (?:to|do)|do not (?:edit|change))\b/.test(raw))return []
 // A negated role, delegated authority, owner + named role and permission
 // contingent on prior approval require relations this table can't represent.
 // Abstain instead of dropping a qualifier and reversing the actor.
 if(/非(?:普通|管理员|主管|研究员|科研人员|会员|受限|限制|申请人|发起人|创建者)|(?:不是|并非)(?:本人|所有者|管理员|主管|研究员|科研人员|普通读者|普通会员|申请人|发起人|创建者)|不属于|不能不|不得不|未(?:付款|支付|审核|审批|提交|取消|完成|过期)|未经|不经|审批未通过|审批失败|审批中|审核中|代(?:为|办|替)|(?:管理员|主管|普通用户|普通会员|员工).{0,12}(?:自己|本人|他人|别人|其他人)|(?:通过审批|同意后|授权后|审批后|审核后|批准后)|\b(?:non[- ](?:admin(?:istrator)?s?|managers?|regular|members?|researchers?)|not (?:an? )?(?:admin(?:istrator)?s?|owner|regular)|their own|on behalf of|unpaid|unapproved|only after)\b/.test(raw))return []
 if(otherwise.test(raw)||/\d+\s*(?:至|到|[-~])\s*\d+/.test(raw))return []
 const prose=raw.replace(/((?:已(?:经)?(?:完成|审批|审核|取消|付款|支付|提交)|待审批|提交后)(?:时|后)?),/g,'$1').replace(/((?:已(?:经)?达到|已有|刚好|达到|已满)\s*\d+\s*(?:本|册|笔|条|单|件|项)(?:时)?),/g,'$1')
 const parts=prose.split(/[,;。!\n]|\.(?=\s|$)/).map(s=>s.trim()).filter(Boolean)
 if(parts.length>40||parts.some(s=>s.length>360))return []
 const actionSet=[...new Set(parts.map(actionOf).filter(Boolean))]
 if(!actionSet.length)return []
 if(actionSet.length===1)return complete(rowsFor(parts,actionSet[0]),raw)
 // Ambiguous fragments must not flow from one operation to another.
 return actionSet.flatMap(action=>complete(rowsFor(parts.filter(s=>actionOf(s)===action),action),'')).slice(0,16)
}
