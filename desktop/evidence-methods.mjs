// A passing result can identify a new test, not arbitrary neighbouring source.
// Only handle ordinary JUnit methods and pytest functions. Never import the
// project's code or follow names in an XML report to find files.
import {trackedBytes} from '../tracker/project.mjs'

const javaTest=/(?:^|\/)(?:src\/test\/java\/(?:[\w$]+\/)*[\w$]+|[\w$]+(?:Tests?|TestCase|Spec))\.java$/
const pythonTest=/(?:^|\/)(?:test_[\w]+|[\w]+_test)\.py$/
const simple=/^[a-zA-Z_]\w{0,95}(?:\(\))?$/

// Keep offsets in the original string. The lexical scan is for declaration
// boundaries only. The assertion analyser needs the original literal values.
function skeleton(src,python){
 if(!python&&(/\\u+[0-9a-fA-F]{4}/.test(src)||src.includes('"""')))return
 let start=0,out=''
 for(let i=0;i<src.length;){
  const ch=src[i]
  let end,literal=false
  if(python?ch==='#':src.startsWith('//',i)){
   end=src.indexOf('\n',i)
   if(end===-1)end=src.length
  }else if(!python&&src.startsWith('/*',i)){
   end=src.indexOf('*/',i+2)
   if(end<0)return
   end+=2
  }else if(ch==="'"||ch==='"'){
   literal=true
   const quote=python&&src.startsWith(ch.repeat(3),i)?ch.repeat(3):ch
   end=i+quote.length
   while(end<src.length&&!src.startsWith(quote,end)){
    if(src[end]==='\n'&&quote.length===1)return
    end+=src[end]==='\\'?2:1
   }
   if(end>=src.length)return
   end+=quote.length
  }else{
   if(python&&ch==='\\')return
   i++;continue
  }
  out+=src.slice(start,i)+(literal?'~':' ')+src.slice(i+1,end).replace(/[^\n]/g,' ')
  i=start=end
 }
 return out+src.slice(start)
}

const testMethod=/^@(?:org\.junit\.(?:jupiter\.api\.)?)?Test\s+(?:(?:public|protected|final)\s+){0,3}void\s+([A-Za-z_]\w*)\s*\(\s*\)\s*(?:throws\s+[\w.]+(?:\s*,\s*[\w.]+)*\s*)?$/

function java(file,src,code,accept){
 const type=file.split('/').at(-1).slice(0,-5)
 const pkg=code.match(/^\s*package\s+([\w.]+)\s*;/)?.[1]
 if(!pkg&&/\bpackage\b/.test(code))return
 const group=pkg?pkg+'.'+type:type
 if(!('/'+file).endsWith('/'+group.replaceAll('.','/')+'.java'))return
 let depth=0,pos=0,inClass=false,pending
 const found=[]
 for(const {0:s,index:i} of code.matchAll(/[{};]/g)){
  if(s===';'){
   if(depth<2)pos=i+1
  }else if(s==='{'){
   if(depth===0){
    const header=code.slice(pos,i).trim()
    inClass=header.match(/^(?:(?:public|final)\s+){0,2}class\s+([\w$]+)(?:\s+extends\s+[\w.]+)?$/)?.[1]===type
    pos=i+1
   }else if(depth===1&&inClass){
    const header=code.slice(pos,i)
    const match=testMethod.exec(header.trim())
    if(match)pending={name:match[1],start:pos+header.search(/\S/)}
   }
   depth++
  }else{
   if(--depth<0)return
   if(depth===1&&pending){
    found.push({...pending,end:i+1})
    pending=undefined
   }
   if(depth<2)pos=i+1
  }
 }
 if(depth===0)for(const m of found)accept(m.name,m.start,m.end,expected=>expected===group)
}

function python(file,src,code,accept){
 if(/[\t\f]/.test(code))return
 const module=file.slice(0,-3).replaceAll('/','.')
 const lines=[]
 for(const {index,0:text} of code.matchAll(/^ *\S.*$/gm)){
  const indent=text.search(/\S/)
  lines.push({index,indent,content:text.slice(indent)})
 }
 let owner,level
 for(let i=0;i<lines.length;i++){
  const {index,indent,content}=lines[i]
  if(!indent){
   owner=content.match(/^class +(Test\w*) *(?:\((?:(?:unittest\.)?TestCase)?\) *)?: *$/)?.[1]
   level=undefined
  }else if(!owner||(level??=indent)!==indent)continue
  const match=content.match(/^(?:async +)?def +(test_\w+) *\([^()]*\) *(?:-> *None *)?:/)
  if(!match||lines[i-1]?.content.startsWith('@'))continue
  let j=i+1,nested=false
  while(j<lines.length&&lines[j].indent>indent){
   if(/^(?:class|(?:async +)?def) +/.test(lines[j].content))nested=true
   j++
  }
  i=j-1
  if(nested)continue
  // pytest may use a module path relative to its rootdir. Even then, the
  // filename stem and (for methods) the class must both be present.
  const suffix=indent?'.'+owner:''
  const shortest=module.split('.').at(-1)+suffix
  const group=module+suffix
  accept(match[1],index,lines[j]?.index??src.length,expected=>
   expected.length>=shortest.length&&('.'+group).endsWith('.'+expected))
 }
}

// Existing files must be verifiable against the exact original text cached by
// createReview, not a line count or a report's assertion that a method is new.
function appended(file,src,baseline){
 if(!Object.hasOwn(baseline.files,file))return 0
 const old=baseline.originalTests?.get(file)
 if(!old)return -1
 if(file.endsWith('.java')&&!old.endsWith('}'))return -1
 const head=file.endsWith('.java')?old.slice(0,-1).trimEnd():old
 return src.startsWith(head+'\n')?head.length:-1
}

export async function executedMethods(project,baseline,state,added){
 if(!project?.worktree||!Array.isArray(added)||!added.length||added.length>40||!state?.files||!baseline?.files)return []
 if([baseline,state].some(s=>s.worktree&&s.worktree!==project.worktree))return []
 const rows=new Map()
 for(const test of added){
  if(typeof test?.name!=='string'||!simple.test(test.name))continue
  const name=test.name.replace(/\(\)$/,'')
  const valid=test.status==='pass'&&typeof test.group==='string'&&test.group.length>0&&
   (!test.id||test.id===JSON.stringify([test.group,test.name]))
  rows.set(name,!rows.has(name)&&valid?test.group:null)
 }
 if(![...rows.values()].some(Boolean))return []
 const files=Object.keys(state.files).filter(f=>state.files[f]!==baseline.files[f]&&
  !/(?:^|\/)src\/main\//.test(f)&&(javaTest.test(f)||pythonTest.test(f)))
 if(files.length>64)return []
 const found=new Map()
 let remaining=2*1024*1024
 for(const file of files){
  let src
  try{
   const raw=await trackedBytes(project,file,state.files[file],Math.min(remaining,256*1024))
   remaining-=raw.length
   src=new TextDecoder('utf-8',{fatal:true}).decode(raw).replace(/\r\n?/g,'\n')
  }catch{return []}
  const offset=appended(file,src,baseline)
  if(offset<0)continue
  const py=file.endsWith('.py'),code=skeleton(src,py)
  if(!code)continue
  const parse=py?python:java
  parse(file,src,code,(name,start,end,matches)=>{
   const expected=rows.get(name)
   if(!expected||!matches(expected))return
   const unique=!found.has(name)&&start>=offset&&end-start<=24*1024
   found.set(name,unique?src.slice(start,end).trimEnd():null)
  })
 }
 return [...rows.keys()].filter(name=>found.get(name)).map(name=>({name,body:found.get(name)}))
}
