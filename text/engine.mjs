// 位置始终指向输入串的半开区间，使用 String.slice 的偏移量。规范化只用于比较。
export const LIMIT = 1200
export const lengthOf = value => Array.from(value).length
export const stateNames = { allowed: '按要求修改', missed: '疑似漏改', extra: '疑似多改', uncertain: '待确认' }

const party = '甲方|乙方|丙方|丁方|我方|对方|贵方|买方|卖方|甲组|乙组|丙组|供应商|客户'
const number = '(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]+)?'
const money = '(?:亿|万|千|百)?(?:美元|欧元|港元|日元|英镑|人民币|元)'
const rules = [
  ['condition', '(?:收到(?:全部|首笔)?(?:预付款|货款|首款|定金|首付款|款项)|合同(?:签订|生效)|审核通过|付款|付清|确认|验收(?:合格)?|申请通过|签约|下单|支付成功|审批通过)(?:之)?(?:后|前|起)'],
  ['amount', '(?:人民币|美元|欧元|[￥¥$])?'+number+'[ \\t]*'+money+'|(?:人民币|美元|欧元|[￥¥$])'+number+'(?:万|亿)?'],
  ['number', number],
  ['time', '个工作日|个自然日|工作日|自然日|小时|分钟|秒钟|毫秒|个月|日|天|月|年|时|秒|周'],
  ['unit', '百分比|平方米|公顷|公斤|千克|公里|千米|毫升|升|吨|米|套|本|台|件|箱|辆|份|次|人|个|%|％'],
  ['party', party],
  ['action', '发货|到货|送达|交付|交货|交付使用|发出|签收|支付|收款|退款|接收|提供|承担|验收'],
  ['promise', '拟于|计划于|预计于|承诺于|保证于|拟|预计|计划|保证|承诺|必须|可能|原则上|应该|应当|建议|一定|确保|务必|有望'],
  ['limit', '不超过|不高于|不低于|不少于|不多于|至少|至多|最多|少于|多于|超过|以内|以下|以上|仅限|为'],
  ['negative', '不包含|不包括|不承担|不含|包含|包括|禁止|不得|允许|暂不|不再|取消|不能|可以|无需|不|未|无'],
  ['direction', '之前|之后|以前|以后|前|后|以内|内|外'],
  ['break', '\\r\\n|\\n|\\r|[。！？；]'],
  ['space', '[\\t \\u3000]+'],
  ['text', '[a-zA-Z]+|.']
]
const matcher = new RegExp(rules.map(([, pattern]) => '('+pattern+')').join('|'), 'gu')
function tokenize(value) {
  return Array.from(value.matchAll(matcher), m => ({
    text: m[0], kind: rules[m.slice(1).findIndex(v => v !== undefined)][0]
  }))
}

// 优先保留段落边界和相同原词。相同类型的异值弱匹配，例如数字只与数字配对。
function align(original, draft) {
  const a = tokenize(original), b = tokenize(draft)
  const rows = Array.from({length:a.length + 1}, () => new Uint16Array(b.length + 1))
  function score(x, y) {
    if (x.text === y.text) return x.kind === 'break' ? 20 : x.kind === 'space' ? 1 : 7
    if (x.kind === 'number' && y.kind === 'amount' || x.kind === 'amount' && y.kind === 'number') return 2
    return x.kind === y.kind && !['text','break','space'].includes(x.kind) ? 3 : 0
  }
  for (let i=a.length-1; i>=0; i--) {
    for (let j=b.length-1; j>=0; j--) {
      rows[i][j] = Math.max(rows[i+1][j], rows[i][j+1], rows[i+1][j+1]+score(a[i],b[j]))
    }
  }
  let i=0, j=0, left=0, right=0
  const parts = []
  function append(x, y, kind) {
    const prev = parts.at(-1)
    const insertion = !x && !prev?.x
    const removal = !y && !prev?.y
    const changed = x !== y
    if (prev && prev.changed && changed && (
      (insertion || removal) ||
      (prev.kind === 'text' && kind === 'text') ||
      (prev.kind === 'space' || kind === 'space') && (!prev.y || !prev.x) && (!x || !y)
    )) {
      if (kind !== 'space' && prev.kind !== kind) prev.kind = prev.kind === 'space' ? kind : 'text'
      prev.x += x
      prev.y += y
    } else {
      parts.push({x, y, kind, left, right, changed})
    }
    left += x.length
    right += y.length
  }
  while (i<a.length || j<b.length) {
    const x=a[i], y=b[j]
    if (x && y && score(x,y) && rows[i][j] === rows[i+1][j+1]+score(x,y)) {
      append(x.text, y.text, y.kind === 'amount' ? y.kind : x.kind)
      i++
      j++
    } else if (x && (!y || rows[i+1][j] >= rows[i][j+1])) {
      append(x.text, '', x.kind)
      i++
    } else {
      append('', y.text, y.kind)
      j++
    }
  }
  // 单位不变时，将原样的单位一起展示。单位本身发生变化时，可以独立恢复。
  for (let k=0; k<parts.length; k++) {
    const p = parts[k]
    if (p.kind !== 'number' || !p.x || !p.y) continue
    let next = k+1
    if (parts[next]?.kind === 'space' && !parts[next].changed) next++
    if (!['time','unit'].includes(parts[next]?.kind) || parts[next].changed) continue
    p.suffix = parts.splice(k+1, next-k).map(s=>s.x).join('')
    p.x += p.suffix
    p.y += p.suffix
  }
  return parts
}

const compact = t => t.replace(/\s+/gu,'')
const amountUnit = /[亿万千百]?(?:美元|欧元|港元|日元|英镑|人民币|元)$/
function amount(t) {
  const digits = t.match(/[0-9][0-9,.]*/)?.[0]
  if (!digits) return null
  const [whole,fraction=''] = digits.replaceAll(',','').split('.')
  const currency = t.match(/美元|欧元|港元|日元|英镑|\$/)?.[0] || '人民币'
  const scale = {亿:8,万:4,千:3,百:2}[t.match(/[亿万千百]/)?.[0]] || 0
  return { value: BigInt(whole + fraction) * 10n ** BigInt(scale), decimals: fraction.length, currency:currency==='$'?'美元':currency }
}
function describeAmount(x,y) {
  const a=amount(x), b=amount(y)
  if (!a || !b || !amountUnit.test(x) && /^\d/.test(x) || !amountUnit.test(y) && /^\d/.test(y)) {
    return ['金额单位变化','请核对币种、数量单位和适用范围。']
  }
  if (a.currency !== b.currency) return ['币种变化','币种由'+a.currency+'变为'+b.currency+'，请核对结算约定。']
  const left = a.value * 10n ** BigInt(b.decimals)
  const right = b.value * 10n ** BigInt(a.decimals)
  if (left === right) return ['金额写法变化','金额数值等价，仅书写方式发生了变化。']
  const diff = left === right*10000n ? '金额缩小到原来的万分之一。'
    : left*10000n === right ? '金额增至原来的 1 万倍。'
    : left > right ? '金额减少。' : '金额增加。'
  return ['金额变化',diff+'请核对数字与金额单位。']
}

function paragraph(value, index) {
  const before = value.slice(0,index).split(/\r\n|\r|\n/)
  return { paragraph: before.length, offset: lengthOf(before.at(-1))+1 }
}
function contextAt(value, start, end) {
  const delimiters = /[。；！？\n\r]/
  const left = value.slice(0,start).split(delimiters).at(-1)
  const right = value.slice(end).split(delimiters)[0]
  return left + value.slice(start,end) + right
}

function describe(p, original) {
  const {kind, x, y, left} = p
  const sentence = contextAt(original,left,left+x.length)
  switch (kind) {
    case 'amount': return describeAmount(x,y)
    case 'condition': return [!y?'起算条件缺失': !x?'新增起算条件':'时间条件变化','请确认义务从什么时候开始，以及是否仍需满足前提条件。']
    case 'party':
      if (/(运输费|运费|费用)/.test(sentence) && sentence.includes('承担')) {
        return ['费用承担方变化','请核对费用由谁承担，确认付款责任是否转移。']
      }
      return ['责任主体变化','请核对谁向谁履行义务，交付方和接收方是否变化。']
    case 'direction': return ['时间或范围方向变化','请核对期限的起止方向与边界，日期相同也可能改变履行时间。']
    case 'limit': return ['范围限制变化','上限、下限与确定值含义不同，请核对适用边界。']
    case 'negative': return ['否定或限制变化','请确认是否改变了许可、禁止或责任范围。']
    case 'action': return ['履行动作变化','请核对承诺的具体动作，发货、到货等可能对应不同的责任。']
    case 'promise': return ['承诺强度变化',/拟|计划|预计|建议/.test(x) && /承诺|保证|必须|确保/.test(y) ? '原来的计划或建议变为明确承诺或要求，请确认是否接受。':'请确认修改是否增强或减弱了原有承诺。']
    case 'time': return ['时间单位变化','时间口径可能改变，请核对约定。“天”本身没有说明是否按工作日计算。']
    case 'unit': return ['数量单位变化','请确认计量单位与数量是否对应。']
    case 'number': return [/[年月日时分秒]/.test(p.suffix||'')?'时间数值变化':'数量变化','请核对数字、对应对象与单位是否符合预期。']
    default: return [!x?'新增内容': !y?'删除内容':'文字变化', !(x+y).trim() ? '空白或段落位置发生变化。':'请结合上下文确认这处文字变化是否保留原意。']
  }
}

// 只接受有明确旧值和新值的替换。遇到无法唯一定位的要求，不自动批准任何变化。
const numeral = '[零一二三四五六七八九十百0-9]+'
const replacement = new RegExp('^(?:(?:只|仅)?(?:需要)?(?:把|将)?)?(?:第('+numeral+')段(?:的)?)?(.+?)(?:修改为|改为|改成|替换为|调整为|换成|变为)(.+)$')
const roleChange = new RegExp('^('+party+')承担(?:运输费|运费)$')
const singleParty = new RegExp('^(?:'+party+')(?:承担(?:运输费|运费)?)?$')
const numericChange = new RegExp('^('+number+')(.*)$')
const clean = s => compact(s).replace(/[“”「」"‘’]/gu,'')
function paraNumber(s) {
  if (!s || /^\d+$/.test(s)) return Number(s || 0)
  const digit = n => '零一二三四五六七八九'.indexOf(n)
  const [tens,ones] = s.split('十')
  if (ones === undefined) return digit(tens)
  return (tens ? digit(tens) : 1)*10+(ones ? digit(ones) : 0)
}

function parseRequirements(original, parts, instruction) {
  const warnings = [], targets = new Map()
  const clauses = instruction.split(/[，；。;、\n]|并(?=把|将|只|仅)/u).map(clean).filter(Boolean)
  let limited = false
  for (const clause of clauses) {
    if (/^(?:其他|其余|其它)(?:内容|条件|文字|部分)?(?:保持)?不变$/.test(clause)) {
      limited=true
      continue
    }
    const m = clause.match(replacement)
    if (!m) {
      warnings.push('无法确定“'+clause+'”的具体目标，请对照原句确认。')
      continue
    }
    const index=paraNumber(m[1])
    if (/^(?:仅|只)/.test(clause)) limited=true
    let from=m[2], to=m[3], scope=''
    const role = from.match(roleChange)
    if (role && singleParty.test(to)) {
      from=role[1]
      to=to.split('承担')[0]
      scope='运输费'
    }
    const timed = from.match(/^(发货|交付|到货|付款)(?:期限|时间|时限)?从(.+)$/)
    if (timed) [,scope,from]=timed
    const candidates = parts.filter(p=>{
      if (!p.x || index && p.a.paragraph !== index) return false
      const old = clean(p.x)
      if (scope) {
        const sentence = contextAt(original,p.left,p.left+p.x.length)
        if (scope==='运输费') {
          if (!/(运输费|运费)/.test(sentence) || !sentence.includes(from+'承担')) return false
        } else if (!sentence.includes(scope)) return false
      }
      return old===from || (p.kind==='number' && old.match(numericChange)?.[1]===from)
    })
    if (candidates.length!==1) {
      warnings.push('“'+from+'”'+(candidates.length?'对应多处文字':'无法在指定范围唯一定位')+'，请补充段落或核对原稿。')
      continue
    }
    const p=candidates[0]
    if (targets.has(p) && targets.get(p)!==to) {
      warnings.push('“'+from+'”有多个修改目标，请确认最终要求。')
      continue
    }
    if (p.kind==='number' && (!numericChange.test(to) || (/^\d+(?:\.\d+)?$/.test(from) && !/^\d+(?:\.\d+)?$/.test(to)))) {
      warnings.push('请确认“'+from+'”的目标值和单位。')
      continue
    }
    targets.set(p,to)
  }
  if (instruction.trim() && !targets.size && !warnings.length) warnings.push('缺少可定位的修改目标，请对照要求逐处确认。')
  if (warnings.length) targets.clear()
  return { targets, warnings, limited: limited && targets.size > 0 }
}

function ambiguousLocation(original,draft) {
  const lines = s => s.split(/\r\n|\r|\n/).filter(line=>line.trim())
  const a = lines(original), b=lines(draft)
  if (a.length !== b.length) {
    if (new Set(a).size<a.length || new Set(b).size<b.length) return true
    if (a.length && b.length && !a.some(line=>b.includes(line)) && Math.min(a.length,b.length)>1) return true
  }
  let last=-1
  for (const line of a) {
    const i=b.indexOf(line)
    if (i<0) continue
    if (i<last) return true
    last=i
  }
  return false
}

export function review({ original,draft,instruction='' }) {
  if (!original.trim() || !draft.trim()) throw new Error('请同时提供原稿和改稿。')
  if ([original,draft,instruction].some(s=>lengthOf(s)>LIMIT)) throw new Error('每份最多 '+LIMIT+' 字符，请分段核对。')
  const parts=align(original,draft)
  for (const p of parts) {
    p.a=paragraph(original,p.left)
    p.b=paragraph(draft,p.right)
  }
  const {targets,warnings,limited}=parseRequirements(original,parts,instruction)
  const ambiguous=ambiguousLocation(original,draft)
  if (ambiguous) {
    warnings.push('段落可能重排或重复，位置无法唯一确定。请对照两稿手动编辑。')
    targets.clear()
  }
  const items=[]
  for (const p of parts) {
    const target=targets.get(p)
    if (!p.changed && !target) continue
    let [title,note] = describe(p,original)
    let state=limited && !ambiguous ? 'extra' : 'uncertain'
    if (target) {
      const actual=clean(p.y)
      const matched = actual===target || (p.kind==='number' && p.suffix && actual===target+clean(p.suffix))
      if (matched && !p.changed) continue
      state=matched?'allowed':'missed'
      if (!matched) {
        title='修改目标未落实'
        note='要求改为“'+target+'”，当前'+(actual?'是“'+p.y+'”':'已删除')+'。请核对后手动编辑改稿。'
      }
    }
    items.push({...p,id:items.length,title,note,state,target,restorable:p.changed && !ambiguous})
  }
  return {items,warnings}
}

export function restore(draft, item) {
  const {right,x,y}=item
  if (!item.restorable || draft.slice(right,right+y.length)!==y) throw new Error('当前位置已变化，请重新核对。')
  const next=draft.slice(0,right)+x+draft.slice(right+y.length)
  if (!next.trim() || lengthOf(next)>LIMIT) throw new Error('恢复后改稿为空或超过长度限制，请手动编辑。')
  return next
}
