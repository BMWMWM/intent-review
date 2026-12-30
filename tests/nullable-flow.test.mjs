import test from 'node:test'
import assert from 'node:assert/strict'
import {nullableRisks} from '../desktop/nullable-flow.mjs'
import {feedbackJSON} from '../tracker/bridge.mjs'

const request='长期会员的优惠券可以不设置截止时间。'
const producer=`package sales.offer;
interface Events {
 @Value class Issued {
  @NonNull UUID id = UUID.randomUUID();
  @NonNull Instant issued;
  Instant expires;
  static Issued now(Window validity) {
   return new Issued(Instant.now(), validity.end().getOrNull());
  }
 }
}`
const proxy=`package sales.domain;
import sales.offer.Events.Issued;
@Value class Ready {
 Entitlement redeem(Issued event) {
  return new Entitlement(key, event.getExpires(), new Revision(Version.zero()));
 }
}`
const target=`package sales.domain;
@Value
@AllArgsConstructor(access = AccessLevel.PACKAGE)
class Entitlement {
 @NonNull Id key;
 @NonNull
 Instant expires;
 @NonNull Revision revision;
 Entitlement(Id key, Instant expires) {
  this(key, expires, new Revision(Version.zero()));
 }
}`
const files=(a=producer,b=proxy,c=target)=>[
 ['src/main/java/sales/offer/Events.java',a],
 ['src/main/java/sales/domain/Ready.java',b],
 ['src/main/java/sales/domain/Entitlement.java',c]
]

test('经过事件构造、同类型参数、同字段读取和下游构造参数后提示空值可能被拒绝',()=>{
 const [risk]=nullableRisks(request,files())
 assert.equal(risk.kind,'nullable')
 assert.equal(risk.file,'Entitlement.java')
 assert.equal(risk.line,6)
 assert.match(risk.detail,/非空/)
 assert.match(risk.hint,/下游/)
 assert.doesNotMatch(risk.hint,/Entitlement|Issued|expires|Window|优惠券|\//)
 assert.notEqual(feedbackJSON('stop',{decision:'block',reason:risk.hint}),'{}')
 for(const text of ['会员可无限期使用。','字段为空时继续执行。','May be null when no deadline is set.','The period may be open-ended.']){
  assert.equal(nullableRisks(text,files()).length,1)
 }
 for(const value of ['null','validity.end().orElse(null)']){
  assert.equal(nullableRisks(request,files(producer.replace('validity.end().getOrNull()',value))).length,1)
 }
})

test('放开非空要求、换参数或修改字段后不再提示，读错字段或加保护条件不能当作直通',()=>{
 for(const src of [
  files(producer,proxy,target.replace('@NonNull\n Instant expires;','Instant expires;')),
  files(producer,proxy,target.replace('Instant expires;', 'Instant deadline;')),
  files(producer,proxy,target.replace('Instant expires;', 'LocalDate expires;')),
  files(producer,proxy.replace('event.getExpires()', 'event.getIssued()')),
  files(producer,proxy.replace('event.getExpires()', 'Objects.requireNonNullElse(event.getExpires(), now)')),
  files(producer,proxy.replace('return new','if (event.getExpires() == null) return fallback; return new')),
  files(producer,proxy.replace('key, event.getExpires()', 'event.getExpires(), key')),
  files(producer,proxy.replace('event.getExpires()', 'other.getExpires()')),
  files(producer,proxy.replace('redeem(Issued', 'redeem(Other')),
  files(producer,proxy.replace('import sales.offer.Events.Issued;', 'import other.Events.Issued;')),
  files(producer,proxy,target.replace('@AllArgsConstructor(access = AccessLevel.PACKAGE)','')),
  files(producer.replace('Instant expires;', '@NonNull Instant expires;')),
  files(producer.replace('getOrNull()', 'get()')),
  files(producer.replace('validity.end().getOrNull()', 'Objects.requireNonNull(validity.end().getOrNull())')),
  files(producer.replace('static Issued now','Instant getExpires() { return Instant.now(); } static Issued now')),
  [...files(),['src/main/java/other/Issued.java','package other; @Value class Issued { Instant expires; }']]
 ])assert.deepEqual(nullableRisks(request,src),[])
})

test('注释、字符串和测试来源不形成数据流，未提及可空条件时不出提示',()=>{
 for(const src of [
  files(producer.replace('validity.end().getOrNull()', 'other /* validity.end().getOrNull() */')),
  files(producer,proxy.replace('event.getExpires()', '"event.getExpires()"')),
  files(producer,proxy,target.replace('@NonNull\n Instant', '// @NonNull\n Instant')),
  files(producer,proxy,target.replace('@NonNull\n Instant', '/* @NonNull */ Instant')),
  files().map(([p,s])=>[p.replace('src/main/','src/test/'),s]),
  [null,{},['ignored.java',{}],['Other.java','x'.repeat(195*1024)]]
 ])assert.deepEqual(nullableRisks(request,src),[])
 for(const text of ['',null,'提交前先核对权限。','提交订单时库存不足禁止支付。','无限期'.repeat(2000)])assert.deepEqual(nullableRisks(text,files()),[])
})

test('显式构造仅当原值按顺序直传、参数带非空要求才报告，不推测已处理的入参',()=>{
 const withoutLombok=`package sales.domain;
 class Entitlement {
  Id key;
  Instant expires;
  Revision revision;
  Entitlement(Id key, @NonNull Instant expires, Revision revision) {
   this.key=key;
   this.expires=expires;
   this.revision=revision;
  }
 }`
 const plainEvent=producer.replace('@Value class Issued','class Issued').replace('  static Issued now',`
  Issued(@NonNull Instant issued, Instant expires) {
   this.issued=issued;
   this.expires=expires;
  }
  Instant getExpires(){ return this.expires; }
  static Issued now`)
 const scan=s=>nullableRisks(request,files(plainEvent,proxy,s))
 assert.equal(scan(withoutLombok).length,1)
 assert.equal(scan(withoutLombok)[0].line,6)
 assert.deepEqual(scan(withoutLombok.replace('@NonNull ','')),[])
 assert.deepEqual(scan(withoutLombok.replace('this.expires=expires;', 'this.expires=expires==null?now:expires;')),[])
})
