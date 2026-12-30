import test from 'node:test'
import assert from 'node:assert/strict'
import service from '../desktop/model.cjs'
const name='review:3b'
const local={name,details:{format:'gguf'},size:100}
function mock(payload,info={}){
 const calls=[]
 const request=async(url,data)=>{
  calls.push(url)
  assert.ok(url.startsWith('http://127.0.0.1:11434/api/'))
  assert.equal(data.redirect,'error')
  const result=url.endsWith('/tags')?{models:[local,{...local,name:'example:cloud'},{...local,remote_host:'blocked'}]}:
    url.endsWith('/show')?info:{message:{content:JSON.stringify(payload)}}
  return {ok:true,text:async()=>JSON.stringify(result)}
 }
 return {calls,request}
}
const signal=new AbortController().signal
test('未选择模型时完全不访问服务',async()=>{
 const m=mock({})
 assert.equal((await service.ask('text','',{},signal,m.request)).ok,false)
 assert.equal(m.calls.length,0)
})
test('拒绝云模型标签及远程元数据，不把文本交给它们',async()=>{
 const m=mock({notes:[]},{remote_model:'remote'})
 assert.deepEqual(await service.models(signal,m.request),[name])
 assert.equal((await service.ask('text',name,{original:'一段文本'},signal,m.request)).ok,false)
 assert.ok(!m.calls.some(s=>s.endsWith('/chat')))
})
test('仅展示能从两稿定位的模型建议',async()=>{
 const raw={original:'预计周五发货',revision:'承诺周五到货'}
 const m=mock({notes:[{before:'发货',after:'到货',reason:'动作变化'}]})
 assert.equal((await service.ask('text',name,raw,signal,m.request)).notes[0].reason,'动作变化')
 const wrong=mock({notes:[{before:'额外条件',after:'到货',reason:'不相关'}]})
 assert.equal((await service.ask('text',name,raw,signal,wrong.request)).ok,false)
})
test('拆分必须引用原文，模型不得凭空追加要求',async()=>{
 const m=mock({requirements:['按日期筛选','隐藏手机号']})
 const prompt='按日期筛选，支持撤销。'
 assert.equal((await service.ask('code',name,{prompt},signal,m.request)).ok,false)
 const ok=mock({requirements:['按日期筛选','支持撤销']})
 assert.deepEqual((await service.ask('code',name,{prompt},signal,ok.request)).requirements,['按日期筛选','支持撤销'])
})

