import test from 'node:test'
import assert from 'node:assert/strict'
import {evidenceFor,pathHints} from '../desktop/path-policy.mjs'
const site={id:'a',kind:'scale',method:'scale',file:'Price.java',label:'精度调整',hint:'比较小数位。'}
const profile={id:'a',hits:[1],yes:[],no:[1]}
const basic={type:'BigDecimal',ignoreScale:true,scenario:'输入整数百分数 25%，转换为小数。',expected:'结果为0.25。',planIndex:2}
const show=(text,item=basic,c=site,p=profile)=>evidenceFor([c],[p],{cases:[item]},{text})
test('按明确精度口径过滤，非整数或要求展示、保留小数位时不能误排',()=>{
 const msg='折扣按整数百分数输入。'
 assert.equal(show(msg).summary.irrelevant,1)
 for(const text of [msg+'要保留小数位。','折扣按百分数录入。','金额按两位小数四舍五入。'])assert.equal(show(text).summary.irrelevant,0)
 assert.equal(show(msg,{...basic,ignoreScale:false}).summary.irrelevant,0)
 assert.equal(show(msg,basic,{...site,kind:'units'}).summary.irrelevant,0)
})
test('只有实际日期与需求都远离的单侧年份判断才过滤，空格、近年和历史场景分开',()=>{
 const key={...site,kind:'equal',year:1582},item={...basic,scenario:'从 2026 年 1 月 3 日开始。'}
 assert.equal(show('工作日按 2026 年的日历。',item,key).summary.irrelevant,1)
 assert.equal(show('工作日按 1582 年的日历。',item,key).summary.irrelevant,0)
 assert.equal(show('历史日期还需支持。',item,key).summary.irrelevant,0)
 assert.equal(show('改到下一个工作日。',item,key,{...profile,yes:[1]}).summary.irrelevant,0)
 assert.equal(show('工作日按当年日历。',item,{...key,year:2025}).summary.irrelevant,0)
})
test('路径与命中原计划序号核对，编号错位、重复、未命中却有方向时拒绝',()=>{
 const {byId}=show('汇率按比例计算。')
 assert.deepEqual(pathHints([site],byId,{cases:[basic]})[0].plans,[3])
 for(const p of [{...profile,hits:[2]},{...profile,no:[1,1]},{...profile,hits:[]},{...profile,id:'b'}])assert.throws(()=>show('',basic,site,p))
})
