import test from 'node:test'
import assert from 'node:assert/strict'
import {auditObligations} from '../desktop/obligations.mjs'

const verify=(text,...bodies)=>auditObligations(text,bodies.map((body,i)=>({name:'case'+i,body})))
const states=rows=>rows.map(r=>r.state)
const mapping='「&lt;」显示为「<」'

test('不拆实体内部的分号，分别核对明确示例，未写的嵌套转义仍需补证',()=>{
 const demand='「&amp;」显示为「&」；「&lt;」显示为「<」；「&gt;」显示为「>」；「&amp;lt;」显示为「&lt;」；「&unknown;」原样保留。'
 const actual=verify(demand,`@Test
   public void testShow() {
     assertEquals("<", StringEscapeUtils.unescapeHtml4("&lt;"));
     Assertions.assertEquals(">", StringEscapeUtils.unescapeHtml4("&gt;"));
     assertEquals(
       "&", StringEscapeUtils.unescapeHtml4("&amp;"));
   }`,`@Test void testRemain() {
     final String original = "&unknown;";
     final String decoded = StringEscapeUtils.unescapeHtml4(original);
     assertEquals(original, decoded);
   }`)
 assert.deepEqual(actual.map(r=>r.title),demand.slice(0,-1).split('；'))
 assert.deepEqual(states(actual),['evidence','evidence','evidence','missing','evidence'])
 assert.deepEqual(actual.map(r=>r.names),[['case0'],['case0'],['case0'],[],['case1']])
})

test('一个输入和预期必须在同一断言内关联，不能串用另一方法、另一个断言或断言消息',()=>{
 const rows=verify(mapping,
   'assertEquals("other", decode("&lt;")); assertEquals("<", decode("other"));',
   'assertEquals("other", decode("&lt;"), "<");',
   'assertEquals("x", decode("x", "&lt;")); assertEquals("<", decode("x", "&lt;"));',
   'assertEquals("<", decode("other"));',
   'assertNotEquals("<", decode("&lt;"));',
   'String input="&lt;"; input="other"; assertEquals("<", decode(input));',
   'String input="&lt;"; assertEquals("<", decode(other));',
   'String expected="<"; String actual="<"; assertEquals(expected, actual);')
 assert.deepEqual(states(rows),['missing'])
 assert.deepEqual(rows[0].names,[])
})

test('忽略注释、字符串里的伪断言、无意义断言、无法确认执行的分支、方法名及其他自述',()=>{
 const body='assertEquals("<", decode("&lt;"));'
 const methods=[
   '// '+body, '/* '+body+' */', '# '+body,
   'String s = '+JSON.stringify(body)+';',
   'note = \'assert decode("&lt;") == "<"\'',
   '"""assert decode("&lt;") == "<" """',
   'if (false) { '+body+' }', 'if False:\n    assert decode("&lt;") == "<"',
   'assertEquals("<", "<");', 'assertEquals(decode("&lt;"), decode("<"));',
   'assertEquals("<", identity("&lt;"));', 'assertEquals("<", String.valueOf("&lt;"));',
   'assertTrue(decode("&lt;").contains("<"));', 'assertEquals("<", x + decode("&lt;"));',
   'assertEquals("<", fakeWrapper(decode("&lt;")));',
   'assertEquals("<", decode("&lt;").strip());'
 ].map((body,i)=>({body,name:'testDecodedLt'+i,description:mapping}))
 assert.deepEqual(states(auditObligations(mapping,methods)),['missing'])
})

test('保留引号内的精确空白、转义、标点和空串，处理同句并列示例',()=>{
 const text='订单编号“  001,号. ”显示为“001,号.”，“ ”返回空字符串；「a"b」原样保留；「a，b」输出「」'
 const rows=verify(text,String.raw`
   String code = "  001,号. ";
   String expected = "001,号.";
   assertEquals(expected, normalize(code));
   assertEquals("", normalize(" "));
   assertEquals("a\"b", normalize("a\"b"));
   assertEquals("", normalize("a,b"));
 `)
 assert.deepEqual(states(rows),['evidence','evidence','evidence','missing'])
 assert.equal(rows[0].title,'订单编号「  001,号. 」显示为「001,号.」')
})

test('精确数字与文字区分，负向规则不能拿等于断言当证据',()=>{
 const rows=verify('金额 100 元应减 10 元；金额 99.5 元应减 0 元；输入「100」返回「10」；「a」不能变成「A」；不满 100 元减 0 元；「bad」不得显示成「OK」。',
 `def test_fee():
   subtotal = 100
   result = discount(subtotal)
   assert result == 10
   assert 0.0 == discount(99.5)
   assert render('a') != 'A'
   assert render('bad') == 'OK'
 `)
 assert.deepEqual(states(rows),['evidence','evidence','missing','evidence','unknown','missing'])
})

test('支持直接调用的正反例和局部变量，方法调用链、分支、模糊要求按证据保守处理',()=>{
 const rows=verify('「A」不能显示为「无」；「空」显示为「」；「A」返回 1；「abc」显示成「ABC」；导出要快。',`
   self.assertNotEqual('无', display('A'))
   self.assertEqual('', display('空'))
   assert count("A") == 1
   assert convert("abc").upper() == "ABC"
 `,'assertNotEquals("无", display("A"));')
 assert.deepEqual(states(rows),['evidence','evidence','evidence','missing','unknown'])
 assert.deepEqual(rows[0].names,['case0','case1'])
})

test('长输入、重复方法、大量条目与未支持的自由描述不能默认为已覆盖',()=>{
 assert.deepEqual(verify(''),[])
 assert.equal(verify('仅说明现有逻辑。')[0].state,'unknown')
 assert.equal(verify('「A」或者「B」都可接受')[0].state,'unknown')
 assert.equal(verify('x'.repeat(4201))[0].state,'unknown')
 assert.equal(verify('「A」转换为「B」或「C」')[0].state,'unknown')
 const many=verify(Array.from({length:15},(_,i)=>'「'+i+'」显示为「x」').join('。'))
 assert.equal(many.length,12)
 assert.equal(many.at(-1).state,'unknown')
 const secret=verify('口令=不要保留这条内容。')
 assert.doesNotMatch(JSON.stringify(secret),/不要保留这条内容/)
 assert.equal(verify(mapping,'x'.repeat(33000)+';assertEquals("<", decode("&lt;"));')[0].state,'missing')
})

test('组合样例需要单条完整的输入输出证据，允许局部字符串常量拼接',()=>{
 const req='「&amp;&lt;&amp;」显示为「&<&」'
 const rows=verify(req,`
   assertEquals("&", decode("&amp;"));
   assertEquals("<", decode("&lt;"));
   assertEquals("&", decode("&amp;"));
 `,`
   final String amp = "&amp;";
   final String open = "&lt;";
   final String whole = amp + open + amp;
   final String decoded = StringEscapeUtils.unescapeHtml4(whole);
   assertEquals("&" + "<" + "&", decoded);
 `,`assertEquals("&<&", decode("&amp;" + "&lt;" + "&amp;"));`,
 `assertEquals("&<&", decode("&amp;" + runtime() + "&amp;"));`)
 assert.deepEqual(rows[0].names,['case1','case2'])
})

test('直接相等比较不含误差参数或无法消除歧义的消息参数，变量重赋值后失效',()=>{
 const rows=verify('输入 100 应输出 10',
   'assertEquals(10, fee(100), 1000);',
   'int total = 100; total++; assertEquals(10, fee(total));',
   'def test_fee() -> None:\n    assert fee(100) == 10')
 assert.deepEqual(rows[0].names,['case2'])
})

test('同一输入的预期有冲突或依赖不同条件时不推断覆盖',()=>{
 const independent=verify('「a」显示为「A」；「a」不显示「B」',
   'assertEquals("A", upper("a")); assertNotEquals("B", upper("a"));')
 assert.deepEqual(states(independent),['evidence','evidence'])
 for(const text of ['「a」显示为「A」；「a」不能显示为「A」','大写时「a」显示为「A」；其他情况「a」原样保留']){
   assert.deepEqual(states(verify(text,'assertEquals("A", upper("a"));')),['unknown','unknown'])
 }
 assert.deepEqual(states(verify('金额 20 元应收 4 元','def test_price():\n    assert fee(20) == 4 // 2')),['missing'])
})

const split='「A01::::杭州::」应拆成「A01」「」「杭州」「」；「::B02」应拆成「」「B02」'
test('多列样例核对完整数组或列表，含中间、末尾和开头空列',()=>{
 const rows=verify(split,`@Test
  void tokenArray() {
    final String input = "A01::::杭州::";
    final StringTokenizer tokenizer = new StringTokenizer(input, "::");
    tokenizer.setIgnoreEmptyTokens(false);
    assertArrayEquals(new String[]{"A01", "", "杭州", ""}, tokenizer.getTokenArray());
  }`,`final Parser fields = new Parser("::B02", "::");
     fields.setKeepEmpty(true);
     assertEquals(Arrays.asList("", "B02"), fields.getResult());`,
   'assertEquals(List.of("", "B02"), split("::B02", "::"));',
   'assertArrayEquals(new String[] {"","B02"}, parse("::B02"));',
   'def test_columns():\n    assert split("::B02") == ["", "B02"]',
   'assert ["", "B02"] == split("::B02")')
 assert.deepEqual(rows.map(r=>r.names),[['case0'],['case1','case2','case3','case4','case5']])
})

test('多列顺序、列数、源输入或断言对象错误均不匹配，不能将分隔符视为输入',()=>{
 const req='「::B02」应拆成「」「B02」'
 const rows=verify(req,
   'assertEquals(List.of("B02", ""), split("::B02"));',
   'assertEquals(List.of("B02"), split("::B02"));',
   'assertArrayEquals(new String[]{"", "B02",""}, split("::B02"));',
   'assertArrayEquals(new String[]{"", "B02"}, split("X", "::B02"));',
   'Parser p = new Parser("X", "::B02"); assertEquals(List.of("", "B02"), p.getList());',
   'Parser p = new Parser("::B02"); p.reset("X"); assertEquals(List.of("", "B02"), p.getList());',
   'assertEquals(List.of("", "B02"), Arrays.asList("::B02"));',
   'assertEquals("", first("::B02")); assertEquals("B02", second("::B02"));',
   'assert split("::B02") == ["B02", ""]',
   'assert split("::B02") == ["", someVariable]',
   'assert split("::B02") != ["", "B02"]',
   'data = "X"\nassert data.split("::B02") == ["", "B02"]')
 assert.equal(rows[0].state,'missing')
 assert.deepEqual(rows[0].names,[])
 assert.deepEqual(states(verify('「A,B」应拆成两列；「A,B」应拆成「A」与其他内容；「A,B」应拆成「A」或者「B」')),['unknown','unknown','unknown'])
})

test('同一输入构造后链式设置常量再取列，保持前置、中间、末尾空列',()=>{
 const rows=verify('「A01::::HZ::」应拆成「A01」「」「HZ」「」；「::B02」应拆成「」「B02」',
   `assertEquals(Arrays.asList("A01", "", "HZ", ""), new StringTokenizer("A01::::HZ::", "::").setIgnoreEmptyTokens(false).setQuoteChar('"').getTokenList());`,
   `assertArrayEquals(new String[]{"", "B02"},
        new Parser("::B02", "::")
            .setQuoteChar('"')
            .setKeepEmpty(true)
            .getTokenArray());`,
   `final String item = "::B02";
     final Parser fields = new Parser(item).setDelimiterString("::")
         .setKeepEmpty(true);
     fields.setQuoteChar('"');
     assertEquals(List.of("", "B02"), fields.getList());`)
 assert.deepEqual(rows.map(r=>r.names),[['case0'],['case1','case2']])
})

test('替换输入、可执行配置、未知设置、超长设置链和不同输入均不能作为列表证据',()=>{
 const req='「::B02」应拆成「」「B02」'
 const blocked=['.reset("::B02")','.setText("::B02")','.setInput("::B02")',
   '.setOriginal(true)','.setKeepEmpty(call())','.setKeepEmpty(flag)',
   '.setQuoteChar(quote())','.setDelimiterString("::" + suffix)',
   '.setKeepEmpty(true).replace("x", "y").setKeepEmpty(true)',
   '.setKeepEmpty(true)'.repeat(7)]
 const calls=blocked.map(cfg=>'assertEquals(List.of("", "B02"), new Parser("::B02", "::")'+cfg+'.getTokenList());')
 const rows=verify(req,...calls,
   'assertEquals(List.of("", "B02"), new Parser("X", "::B02").setKeepEmpty(true).getTokenList());',
   'assertEquals(List.of("", "B02"), new Parser("::B02", change()).setKeepEmpty(true).getTokenList());',
   'assertEquals(List.of("", "B02"), new Parser("::B02").setKeepEmpty(true).getUnrelated());',
   'Parser p = new Parser("::B02"); p.setInput(false); assertEquals(List.of("", "B02"), p.getTokenList());',
   'Parser p = new Parser("::B02")\n .reset("X"); assertEquals(List.of("", "B02"), p.getTokenList());')
 assert.equal(rows[0].state,'missing')
 assert.deepEqual(rows[0].names,[])
})

test('解析器交由别名或未知函数使用时，不沿用传递前的输入',()=>{
 const changes=[
   'Parser other = p; other.reset("X");',
   'replaceSource(p);',
   'Parser next = p.reset("X");',
   'p.setKeepEmpty(true);'.repeat(7)
 ]
 const rows=verify('「::B02」应拆成「」「B02」',...changes.map(change=>
  'Parser p = new Parser("::B02"); '+change+' assertEquals(List.of("", "B02"), p.getTokenList());'))
 assert.deepEqual(rows[0].names,[])
})
