import test from 'node:test'
import assert from 'node:assert/strict'
import {javaExamples} from '../code/java-examples.mjs'

const pom='<project><dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter-api</artifactId><scope>test</scope></dependency></dependencies></project>'
const gradle="dependencies { testImplementation 'junit:junit:4.13.2' }"
const file='src/main/java/com/example/Shipping.java'
const method='public static int fee(int amount) { return amount > 50 ? 0 : 6; }'
function fixture(comment,signature=method,build='pom.xml',manifest=pom){
  return [{path:build,text:manifest},{path:file,text:'package com.example;\npublic final class Shipping {\n'+comment+'\n'+signature+'\n}'}]
}

test('Maven 根据紧邻方法的 Javadoc 逐例生成独立 JUnit 5 类，保持源码证据和包路径',()=>{
  const files=fixture('/**\n * 运费规则\n * @example fee(49) => 6\n * @example Shipping.fee(50) => 0\n */')
  const plans=javaExamples(files)
  assert.equal(plans.length,2)
  assert.deepEqual(plans.map(p=>p.line),[5,6])
  assert.deepEqual(plans.map(p=>p.title),['Shipping.fee(49) 应返回 6','Shipping.fee(50) 应返回 0'])
  assert.equal(new Set(plans.map(p=>p.test)).size,2)
  assert.equal(new Set(plans.map(p=>p.relative)).size,2)
  for(const p of plans){
    assert.equal(p.file,file)
    assert.equal(p.symbol,'fee')
    assert.match(p.test,/^ir_[a-z0-9_]+$/)
    assert.match(p.relative,/^src\/test\/java\/com\/example\/Intent[a-z0-9]+Test\.java$/)
    assert.ok(p.source.startsWith('package com.example;'))
    assert.ok(p.source.includes('public class '+p.relative.split('/').at(-1).slice(0,-5)+' {'))
    assert.ok(p.source.includes('public void '+p.test+'()'))
    assert.ok(p.source.includes('import org.junit.jupiter.api.Test;'))
    assert.ok(p.source.includes('import static org.junit.jupiter.api.Assertions.assertEquals;'))
  }
  assert.match(plans[1].source,/assertEquals\(0, Shipping\.fee\(50\)\);/)
  assert.deepEqual(javaExamples(files.reverse()),plans)
  assert.deepEqual(javaExamples([...files,{path:plans[0].relative,text:'保留已有文件'}]),[plans[1]])
})

test('Gradle 和 Kotlin 构建文件按模块识别 JUnit 4、5，多种参数仅允许类型匹配的字面常量',()=>{
  const files=fixture('// Shipping.flag("常规", true, -1) => false',
    'public static boolean flag(String s, boolean b, int i) { return b; }','build.gradle',gradle)
  const [p]=javaExamples(files)
  assert.ok(p.source.includes('import org.junit.Test;'))
  assert.ok(p.source.includes('import static org.junit.Assert.assertEquals;'))
  assert.ok(p.source.includes('assertEquals(false, Shipping.flag("常规", true, -1));'))
  const other=fixture('/** @example fee(50) => 0 */',method,'build.gradle.kts',
    'testImplementation("org.junit.jupiter:junit-jupiter:5.11.0")')
  const [k]=javaExamples(other.map(item=>({...item,path:'shop/'+item.path})))
  assert.ok(k.relative.startsWith('shop/src/test/java/com/example/'))
  assert.ok(k.source.includes('org.junit.jupiter.api.Test'))
  assert.deepEqual(javaExamples([files[0],{...other[1],path:'shop/'+file}]),[])
})

test('只采用相邻且明确的样例，拒绝错误类、错误方法、注释和字符串里的伪声明',()=>{
  for(const comment of [
    '', '// 满 50 元包邮','/** fee(50) => 0 */','// fee(50) => 0\n',
    '// Other.fee(50) => 0','// fees(50) => 0','// fee(50) => 0\nprivate int y;',
    'String text = "/** @example fee(50) => 0 */";',
    '/* // fee(50) => 0 */','/** @example fee(50) => 0 */ int x;'
  ])assert.deepEqual(javaExamples(fixture(comment)),[],comment)
  for(const signature of [
    method.replace('static ',''),method.replace('public','private'),
    method.replace('int amount','double amount'),'static class Hidden {\n// fee(50) => 0\n'+method+'\n}'
  ])assert.deepEqual(javaExamples(fixture('// fee(50) => 0',signature)),[])
  const files=fixture('// fee(50) => 0')
  assert.deepEqual(javaExamples([files[0],{path:file,text:files[1].text.replace('package com.example','package com.other')}]),[])
  assert.deepEqual(javaExamples([files[0],{path:'../'+file,text:files[1].text}]),[])
})

test('拒绝可执行表达式、拼接代码、Java Unicode 转义、参数个数和类型冲突',()=>{
  for(const s of [
    'fee(25 + 25) => 0','fee(50) => Runtime.getRuntime()','fee(System.exit(1)) => 0',
    'fee(50) => 0; throw new Error()','fee("50") => 0','fee(50) => true',
    'fee(50, 51) => 0','fee() => 0','fee(2147483648) => 0','fee(1.5) => 0'
  ])assert.deepEqual(javaExamples(fixture('// '+s)),[],s)
  const fn='public static String echo(String s){return s;}'
  for(const payload of ['"); throw new Error(); //','\\u0022','x\ny','<script>','password=abc']){
    const arg=JSON.stringify(payload)
    assert.deepEqual(javaExamples(fixture('// echo('+arg+') => "值"',fn)),[])
    assert.deepEqual(javaExamples(fixture('// echo("值") => '+arg,fn)),[])
  }
})

test('缺少可信的 JUnit 依赖或出现冲突时不猜版本',()=>{
  const java=fixture('// fee(50) => 0')[1]
  const v4='<dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version></dependency>'
  assert.equal(javaExamples([java,{path:'pom.xml',text:v4}]).length,1)
  for(const text of ['', '<!-- '+pom+' -->',pom+v4,v4.replace('4.13.2','3.8.2'),'<dependencyManagement>'+v4+'</dependencyManagement>']){
    assert.deepEqual(javaExamples([java,{path:'pom.xml',text}]),[])
  }
  assert.deepEqual(javaExamples([java,{path:'build.gradle',text:'// '+gradle}]),[])
  assert.deepEqual(javaExamples([java]),[])
})
