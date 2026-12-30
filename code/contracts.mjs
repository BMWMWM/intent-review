// Only parse data. Any example that requires running code to interpret the
// arguments or the expected result stays a manual case.
const valueOk=v=>typeof v==='boolean'||typeof v==='string'&&v.length<=180&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v)||Number.isSafeInteger(v)&&Math.abs(v)<=2147483647
const blocked=/^(?:__.*|constructor|prototype|eval|exec|toString|valueOf|getClass|main|exit|wait|notify|notifyAll)$/i
const languages={py:'Python',java:'Java',js:'Node.js',mjs:'Node.js',cjs:'Node.js'}
export function contract(title){
 if(typeof title!=='string'||title.length>420||/[\p{Cc}\p{Cs}]|已隐藏|已遮盖/u.test(title))return
 const m=title.match(/^(?:请|要求|验证|校验|检查|测试)?\s*([\p{L}_][\p{L}\p{N}_-]{0,79}\.(py|java|[cm]?js))\s*(?:中(?:的)?|的|里(?:的)?|[:：])?\s*([A-Za-z_]\w{0,64})\((.*)\)\s*(?:应当?返回|必须返回|预期返回|期望返回|应为|应等于|=>|→)\s*(.+?)\s*[。]?\s*$/u)
 if(!m||blocked.test(m[3])||m[2]==='java'&&!/^[A-Za-z_]\w*\.java$/.test(m[1]))return
 try{
  const args=JSON.parse('['+m[4]+']'),expected=JSON.parse(m[5])
  if(args.length>8||!args.every(valueOk)||!valueOk(expected))return
  return {title,file:m[1],ext:m[2],language:languages[m[2]],fn:m[3],args,expected}
 }catch{return}
}
export function groupsFor(rows,files){
 const groups=new Map(),seen=new Set()
 for(const row of rows){
  if(row.retired||row.binding||seen.has(row.title))continue
  const spec=contract(row.title)
  if(!spec||!Object.hasOwn(files,spec.file))continue
  seen.add(row.title)
  if(!groups.has(spec.file))groups.set(spec.file,[])
  groups.get(spec.file).push(spec)
 }
 return [...groups.values()].map(items=>items.slice(0,30))
}
// Discovery is a hint for a native approval dialog, never a run grant.
export function recommend(files,watch=''){
 const candidates=Object.keys(files).filter(p=>/^(?:test_[^/]+|[^/]+_test)\.py$/.test(p)||/^(?:运行|验收|测试|验收测试|run[_-]?tests?|acceptance(?:[_-]?tests?)?|review[a-f0-9]{12})\.(?:[cm]?js|py|java)$/i.test(p))
 const entry=candidates.length===1?candidates[0]:''
 const generated=entry.match(/^(Review[a-f0-9]{12})\./)
 return {entry,report:generated?generated[1]+'.xml':watch||'结果.xml',count:candidates.length}
}
