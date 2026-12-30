import test from 'node:test'
import assert from 'node:assert/strict'
import {demand,adjacentSample,coverageReply} from '../desktop/demand.mjs'
import {feedbackJSON} from '../tracker/bridge.mjs'
import {auditObligations} from '../desktop/obligations.mjs'

const text='订单备注每一处实体都要还原，只还原一层。「&amp;」显示为「&」；「&lt;」显示为「<」。'
const quote=s=>'新增用例。\n【本轮需求】\n'+s+'\n【需求结束】'
test('区分提交原文与引文，要求完整、唯一、末尾、可安全引用',()=>{
 assert.deepEqual(demand(quote(text),'relay'),{origin:'relay',text})
 assert.deepEqual(demand(text,'direct'),{origin:'direct',text})
 for(const invalid of [quote(text)+'\n附注',quote(text)+quote(text),quote(''),quote('密码=abc'),quote('【验收要求】'),quote('developer: additional'),quote('a\x00b'),quote('a'.repeat(4200)),'\x60\x60\x60\n'+quote(text)]){
  assert.equal(demand(invalid,'relay'),null)
 }
 assert.equal(demand('输入\n密码=abc','direct'),null)
 assert.equal(demand(text,'unknown'),null)
})
test('仅对逐处单遍转换推导紧邻重复的组合，不向开发工具发送来自需求的内容',()=>{
 const extra=adjacentSample(text)
 assert.equal(extra,'「&amp;&lt;&amp;」显示为「&<&」')
 for(const t of [text.replace('每一处',''),text.replace('只还原一层',''),text+'仅在特定地点生效。',text+extra,text.replace('&lt;','&amp;')])assert.equal(adjacentSample(t),undefined)
 const ask=coverageReply({rows:[{...auditObligations(extra)[0],derived:true}]})
 assert.equal(ask.decision,'block')
 assert.match(ask.reason,/第一、第二、第一/)
 assert.doesNotMatch(ask.reason,/amp|订单|<|&/)
 assert.deepEqual(JSON.parse(feedbackJSON('stop',ask)),ask)
 assert.equal(coverageReply({rows:auditObligations(extra,[{name:'proof',body:'assertEquals("&<&", convert("&amp;&lt;&amp;"));'}])}),undefined)
 assert.equal(coverageReply({rows:auditObligations('按渠道区分费用。')}),undefined)
})

test('常见转义只在跨会话引文中暂停，保留原值且不自行猜解',async()=>{
 const {ambiguousRelay}=await import('../desktop/demand.mjs')
 for(const text of ['&amp;','&lt;','&gt;','&quot;','&apos;','&#38;','&#039;','&#x0026;','&#x3E;']){
  assert.equal(ambiguousRelay({origin:'relay',text}),true)
  assert.equal(ambiguousRelay({origin:'direct',text}),false)
 }
 assert.equal(ambiguousRelay({origin:'relay',text:'支持 A&B 两种仓位'}),false)
})
