import test from 'node:test'
import assert from 'node:assert/strict'
import {observations,checkDecisions} from '../desktop/semantic-evidence.mjs'
import {reviewGuards} from '../desktop/decision-source.mjs'
import {buildRules} from '../desktop/business-rules.mjs'
import {feedbackJSON} from '../tracker/bridge.mjs'
import {coverageReply} from '../desktop/demand.mjs'

const quota='普通读者同时最多预约 5 本书，第 5 本可以预约，第 6 本不能预约。研究员不受 5 本上限限制。'
const notice='普通读者最多同时预约 5 本书。只有真正达到个人上限时才发送已满提醒。研究员不受预约数量上限限制。'
const debt='在申请预约的分馆已有 2 本及以上逾期，普通读者和研究员都不能在该馆预约。1 本不拦截，其他分馆的逾期不算。'
const source=`class Limit { static final int MAX_HOLDS=5; static int MAX_OVERDUE=2;
  void check(){
   if (patron.isRegular() && patron.numberOfHolds() > Limit.MAX_HOLDS) return false;
   if (patron.isRegular() && patron.overdueAt(book.getBranch()) >= Limit.MAX_OVERDUE) {
    return left(Rejection.of("text"));
   }
   if (ok) { if (patron.maximumHoldsAfterHolding(book)) { return events(LimitReached.now()); } }
  }
}`
const guards=(text,s=source)=>reviewGuards(buildRules(text),[['src/main/java/shop/Limit.java',s]])
const method=(role,n,assertion)=>({name:'scenario'+n+role,body:`void testCase() {
 final Patron p = new PatronFactory().create(PatronType.${role}, who, holds(${n}), Map.of());
 var result = p.placeOnHold(book, HoldDuration.closeEnded(duration));
 ${assertion}
}`})
const allow='assertTrue(result.isRight());'
const reject='assertTrue(result.isLeft());'

test('从实际业务代码定位偏一边界、角色绕过和独立提醒分支，修订条件后不再警告',()=>{
 assert.ok(guards(quota).some(r=>r.line===3&&r.detail.includes('6')))
 assert.ok(guards(debt).some(r=>r.line===4&&r.role==='researcher'))
 assert.ok(guards(notice).some(r=>r.line===7&&r.kind==='notification'))
 const fixed=source.replace(' > Limit',' >= Limit').replace('patron.isRegular() && patron.overdue','patron.overdue').replace('if (patron.maximum','if (patron.isRegular() && patron.maximum')
 for(const text of [quota,debt,notice])assert.deepEqual(guards(text,fixed),[])
 assert.deepEqual(guards(quota,'/*'+source+'*/'),[])
 assert.deepEqual(guards(quota,'// if(count>5) return false;'),[])
 assert.deepEqual(guards(quota,'String s="if(count>5) return false;";'),[])
 assert.deepEqual(guards(quota,'if(count > countLimit) return false;'),[])
})
test('同方法绑定角色、已有数量、业务动作和最终布尔判断，反向断言单列',()=>{
 const rules=buildRules(quota)
 const methods=[method('Regular',5,reject),method('Regular',4,allow),method('Researcher',5,allow)]
 assert.ok(checkDecisions(rules,methods).every(r=>r.state==='evidence'))
 const wrong=checkDecisions(rules,[method('Regular',5,allow)])
 assert.equal(wrong.filter(r=>r.state==='conflict').length,1)
 assert.equal(coverageReply({rows:wrong}),undefined)
 assert.deepEqual(observations('void researcher() { assertTrue(true); }'),[])
 assert.deepEqual(observations('void x() { /* p.placeOnHold(a).isLeft() */ assertTrue(fake.isLeft()); }'),[])
 assert.deepEqual(observations('void x() { if(false) assertTrue(p.placeOnHold(a).isLeft()); }'),[])
})
test('预约成功不能单独证明提醒正确，已满副作用需要相应的独立断言',()=>{
 const rules=buildRules(notice)
 const target=rules.find(r=>r.kind==='notification'&&r.role==='researcher')
 const current=method('Researcher',4,allow)
 const risks=guards(notice)
 const a=checkDecisions([target],[current],risks)
 assert.equal(a[0].state,'missing')
 const reply=coverageReply({rows:a})
 assert.match(reply.reason,/研究员.*提醒/)
 assert.deepEqual(JSON.parse(feedbackJSON('stop',reply)),reply)
 const actual=method('Researcher',4,'assertFalse(result.get().getMaximumNumberOhHoldsReached().isDefined());')
 assert.equal(checkDecisions([target],[actual])[0].state,'evidence')
 assert.equal(checkDecisions([target],[method('Researcher',5,'assertTrue(result.get().getLimitNotification().isEmpty());')])[0].state,'missing')
})
test('逾期数量和实际分馆必须能对应，混合两条方法不能证明组合',()=>{
 const r=buildRules(debt).find(r=>r.role==='researcher'&&r.scope==='same'&&r.count===2)
 const m={name:'check',body:`void check(){
 var p=new PatronFactory().create(PatronType.Researcher, id, Set.of(), Map.of(branch,Set.of(one,two)));
 var b=new AvailableBook(bookId,BookType.Restricted,branch,v);
 assertTrue(p.placeOnHold(b, HoldDuration.openEnded()).isLeft());
 }`}
 assert.equal(checkDecisions([r],[m])[0].state,'evidence')
 assert.equal(checkDecisions([r],[{...m,body:m.body.replace('Map.of(branch','Map.of(another')}])[0].state,'missing')
 assert.equal(checkDecisions([r],[method('Researcher',2,reject)])[0].state,'missing')
})

test('同类只读对象记录分馆身份，不能把不同馆或多个馆的逾期数量相加',()=>{
 const fields=`LibraryBranchId home = new LibraryBranchId(UUID.randomUUID());
 LibraryBranchId away = new LibraryBranchId(UUID.randomUUID());
 AvailableBook copy = new AvailableBook(id, BookType.Restricted, home, Version.zero());`
 const inBranch=(map)=>({name:'same',fields,body:`void check(){
 var p=new PatronFactory().create(PatronType.Researcher,id,Set.of(),Map.of(${map}));
 assertTrue(p.placeOnHold(copy,HoldDuration.openEnded()).isLeft());
 }`})
 const rule=buildRules(debt).find(r=>r.role==='researcher'&&r.scope==='same'&&r.count===2)
 const compare=map=>checkDecisions([rule],[inBranch(map)])[0].state
 assert.equal(compare('away,Set.of(one),home,Set.of(two,three)'),'evidence')
 assert.equal(compare('home,Set.of(one),away,Set.of(two)'),'missing')
 assert.equal(compare('away,Set.of(one,two)'),'missing')
 const other={...rule,scope:'other',expected:'allow'}
 const m=inBranch('away,Set.of(one,two)')
 m.body=m.body.replace('isLeft','isRight')
 assert.equal(checkDecisions([other],[m])[0].state,'evidence')
 assert.equal(checkDecisions([other],[{...m,fields:fields.replace('away = new LibraryBranchId(UUID.randomUUID())','away = home')}])[0].state,'missing')
})
test('独立否决条件不能冒充权限判断方向相反',()=>{
 const r={kind:'access',role:'researcher',action:'reserve',subject:'restricted',duration:'open',expected:'allow'}
 const body=`void check(){
 var p=new PatronFactory().create(PatronType.Researcher,id,Set.of(),Map.of(home,Set.of(a,b)));
 var book=new AvailableBook(bookId,BookType.Restricted,home,Version.zero());
 assertTrue(p.placeOnHold(book,HoldDuration.openEnded()).isLeft());
 }`
 assert.equal(checkDecisions([r],[{name:'veto',body}])[0].state,'missing')
 assert.equal(checkDecisions([r],[{name:'wrong',body:body.replace('Map.of(home,Set.of(a,b))','Map.of()')}])[0].state,'conflict')
})
