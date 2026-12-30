// Build a reviewable proposal from explicit method examples. Never interpret
// project code, resolve build plugins or write into a checkout here.
const javaId=/^[A-Za-z_][A-Za-z0-9_]{0,79}$/
const validName=s=>javaId.test(s)&&!/^(?:class|interface|enum|public|private|protected|package|import|this|super|new|void|null|true|false|return|static|int|boolean|long|_)$/.test(s)
const typeOk=(type,x)=>type==='String'
  ? typeof x==='string'&&x.length<=160&&/^[\p{L}\p{M}\p{N} _.,:!?'，。：！？、/+%-]*$/u.test(x)
  : type==='boolean'?typeof x==='boolean':Number.isSafeInteger(x)&&Math.abs(x)<=2147483647
const value=x=>JSON.stringify(x)

// Match an actual test dependency, not a commented example, a build plugin,
// or a transitive dependency from another module.
function junit(file,raw){
  const found=new Set()
  if(file.endsWith('pom.xml')){
    const text=raw.replace(/<!--[\s\S]*?-->/g,'').replace(/<dependencyManagement\b[^>]*>[\s\S]*?<\/dependencyManagement>/g,'')
    for(const part of text.split('<dependency>').slice(1)){
      const end=part.indexOf('</dependency>')
      if(end<0)continue
      const dep=part.slice(0,end)
      const field=k=>dep.match(new RegExp('<'+k+'>\\s*([^<\\s]+)\\s*</'+k+'>'))?.[1]
      const group=field('groupId'),artifact=field('artifactId')
      if(group==='org.junit.jupiter'&&/^junit-jupiter(?:-api)?$/.test(artifact))found.add(5)
      if(group==='junit'&&artifact==='junit'&&/^4(?:\.|$)/.test(field('version')))found.add(4)
    }
  }else{
    for(const line of raw.replace(/\/\*[\s\S]*?\*\//g,'').split(/\r?\n/)){
      const dep=line.trim().match(/^(?:dependencies\s*\{\s*)?(?:testImplementation|testCompile|testCompileOnly)\s*\(?\s*['"]([^'"]{1,200})['"]/i)?.[1]
      if(/^org\.junit\.jupiter:junit-jupiter(?:-api)?(?::|$)/.test(dep))found.add(5)
      if(/^junit:junit:4(?:\.|$)/.test(dep))found.add(4)
    }
  }
  return found.size===1?[...found][0]:0
}

// All spans preserve offsets and line endings. Comment-looking text inside a
// Java string/text block never becomes an instruction to generate a test.
function lexical(text){
  const comments=new Map()
  let line=1
  const code=text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\n/g,(token,i)=>{
    if(token==='\n'){line++;return token}
    if(token.startsWith('/'))comments.set(i+token.length,{at:i,line,token})
    line+=token.split('\n').length-1
    return token.replace(/[^\n]/g,' ')
  })
  return {code,comments}
}

function examplesBefore(text,comments,position){
  const lines=[]
  for(let count=0;count<30;count++){
    let start=position
    while(start>0&&/\s/.test(text[start-1]))start--
    if(text.slice(start,position).split('\n').length>2)break
    const comment=comments.get(start)
    if(!comment)break
    const {token,line,at}=comment
    if(token.startsWith('//')){
      if(text.slice(text.lastIndexOf('\n',at-1)+1,at).trim())break
      lines.unshift({line,s:token.slice(2).trim().replace(/^@example\s+/,'')})
      position=at
    }else{
      if(token.startsWith('/**')){
        const items=token.slice(3,-2).split('\n')
        for(const [i,item] of items.entries()){
          const m=item.replace(/^\s*\*?\s*/,'').match(/^@example\s+(.{1,420}?)\s*$/)
          if(m)lines.push({line:line+i,s:m[1]})
        }
      }
      break
    }
  }
  return lines
}

function parseExample(s,owner,symbol,types,returns){
  if(s.length>420||/[\\\p{Cc}\p{Cs}]|(?:password|token|secret|api[_-]?key|密码|密钥|令牌)/iu.test(s))return
  const match=s.match(/^(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)\((.*)\)\s*(?:=>|->|→|应返回)\s*(.+)$/)
  if(!match||match[1]&&match[1]!==owner||match[2]!==symbol)return
  try{
    const args=JSON.parse('['+match[3]+']')
    const expected=JSON.parse(match[4])
    if(args.length!==types.length||!args.every((arg,j)=>typeOk(types[j],arg))||!typeOk(returns,expected))return
    const call=owner+'.'+symbol+'('+args.map(value).join(', ')+')'
    return {call,expected:value(expected)}
  }catch{return}
}
function tag(text){
  let h=2166136261
  for(let i=0;i<text.length;i++)h=Math.imul(h^text.charCodeAt(i),16777619)
  return (h>>>0).toString(16).padStart(8,'0')
}
function propose(file,text,base,owner,pkg,version,put){
  // Java Unicode escapes are expanded even inside comments before tokenizing.
  if(/\\u+[0-9a-f]{4}/i.test(text))return
  const {code,comments}=lexical(text)
  const packages=[...code.matchAll(/\bpackage\s+([A-Za-z0-9_.]+)\s*;/g)]
  if(packages.length!==(pkg?1:0)||pkg&&packages[0][1]!==pkg)return
  const declaration=code.match(/\bpublic\s+(?:final\s+)?class\s+([A-Za-z_]\w*)\b[^{};]*\{/)
  if(!declaration||declaration[1]!==owner)return
  let depth=1
  const pattern=/[{}]|\bpublic\s+static\s+(?:final\s+)?(int|String|boolean)\s+([A-Za-z_]\w*)\s*\(([^(){};]{0,480})\)\s*(?:throws\s+[\w.,\s]+)?\s*\{/g
  pattern.lastIndex=declaration.index+declaration[0].length
  for(let match;(match=pattern.exec(code));){
    if(match[0]==='}'){if(--depth===0)break;continue}
    if(depth++!==1||!match[1]||!validName(match[2]))continue
    const [,returns,symbol,raw]=match
    const types=raw.trim()?raw.split(',').map(p=>p.trim().match(/^(?:final\s+)?(int|String|boolean)\s+[A-Za-z_]\w*$/)?.[1]):[]
    if(types.length>8||types.some(t=>!t))continue
    for(const {line,s} of examplesBefore(text,comments,match.index)){
      const item=parseExample(s,owner,symbol,types,returns)
      if(!item)continue
      const {call,expected}=item
      const id=tag(file+'\n'+call+'\n'+expected)
      const test='ir_'+id,cls='Intent'+id+'Test'
      const api=version===5?'org.junit.jupiter.api':'org.junit'
      const assertion=version===5?'Assertions':'Assert'
      const relative=base+'src/test/java/'+(pkg?pkg.replaceAll('.','/')+'/':'')+cls+'.java'
      const source=(pkg?'package '+pkg+';\n\n':'')+
        'import '+api+'.Test;\nimport static '+api+'.'+assertion+'.assertEquals;\n\n'+
        'public class '+cls+' {\n    @Test\n    public void '+test+'() throws Exception {\n'+
        '        assertEquals('+expected+', '+call+');\n    }\n}\n'
      put({file,line,symbol,title:call+' 应返回 '+expected,test,source,relative})
    }
  }
}

export function javaExamples(files){
  if(!Array.isArray(files))return []
  const build=new Map(),targets=[],paths=new Set(),plans=new Map()
  let chars=0
  for(const entry of files.slice(0,500)){
    const {path,text}=entry||{}
    if(typeof path!=='string'||path.length>512||typeof text!=='string'||text.length>256*1024||
        /[\\:\p{Cc}]|(?:^|\/)\.|^\/|\/\//u.test(path))continue
    if((chars+=text.length)>4*1024*1024)break
    paths.add(path)
    const manifest=path.match(/^(.*\/)?(?:pom\.xml|build\.gradle(?:\.kts)?)$/)
    if(manifest){
      const base=manifest[1]||''
      build.set(base,build.has(base)?0:junit(path,text))
      continue
    }
    const m=path.match(/^(.*\/)?src\/main\/java\/((?:[A-Za-z_]\w*\/)*)([A-Za-z_]\w*)\.java$/)
    if(m&&validName(m[3])&&m[2].split('/').filter(Boolean).every(validName))targets.push([entry,m])
  }
  for(const [{path,text},m] of targets){
    const base=m[1]||'',pkg=m[2].split('/').filter(Boolean).join('.')
    if(!build.get(base))continue
    propose(path,text,base,m[3],pkg,build.get(base),plan=>{
      if(!paths.has(plan.relative)&&plans.size<100)plans.set(plan.test,plan)
    })
  }
  return [...plans.values()]
}
