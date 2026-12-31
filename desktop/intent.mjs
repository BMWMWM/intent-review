// This is a routing hint for an already authorized project, never an execution
// grant. Unknown text is inert. An explicit restriction wins over a positive
// request, even if the restriction occurs at the end of another paragraph.
const cancel = /^(?:请|麻烦)?(?:先|暂时)?(?:暂停|停下|停止|取消|别继续|不要继续|先等等|撤销)(?:这次|本轮|当前|自动)?(?:操作|开发|执行|任务|验收|测试|修改|修复|协作|改动|补测|流程)?(?:吧|了)?(?:[,.!。;]|$)|^(?:please\s+)?(?:stop|cancel|pause|hold off|never mind)\b/i
// Only forbid an editing verb when it targets development artifacts or is
// a standalone instruction. "不要把备注改成空字符串" describes business behavior.
const noEdits = [
  /(?:不要|不用|请勿|不许|不准|不需|无需|不能|不必|不允许|禁止|不得|暂缓|暂不|勿|别|不)(?:再|去|先|继续|实际|直接|自行|自动|做|进行|任何|对|作出|作|有){0,6}(?:代码|源码|文件|仓库|项目|工程|工作区|工作树|脚本|测试|用例|配置)(?:的|做|进行|作出|任何){0,4}(?:变更|修改|更改|编辑|改动|写入|调整|删除|添加|执行|运行|变动)/,
  /只读|仅供参考|不改任何东西|不做任何操作|(?:先|暂时)?(?:别|不要|不必|不)动手|没(?:有)?(?:要求|让)你(?:改|开发|运行|修复|动|写)|禁止操作|(?:不要|不许|勿|禁止|不允许|不得|别|不)(?:实际|直接|自动)?落盘|暂停执行|暂不实施|暂不落地|只看不改|禁止写入文件/,
  /(?:不要|不用|请勿|不许|不准|不需|无需|不能|不必|不允许|禁止|不得|暂缓|暂不|勿|别|不)(?:再|去|先|继续|实际|直接|自行|自动|手动|做|进行|任何|具体|真的|帮我){0,5}(?:改动?|修改|更改|变更|动|碰|写入|写|编辑|重写|调整|创建|删除|新增|添加|补充?|加|生成|引入|应用|执行|跑|运行|启动|修复|修正|提交|重构|优化)[^。,.!?;]{0,14}(?:代码|源码|源文件|文件|仓库|工作区|工作树|实现|测试|断言|单测|用例|脚本|配置|工程|项目|命令|构建|补丁|程序|pytest|maven|gradle|npm|\.(?:[cm]?[jt]sx?|java|py|go|rs|kt))/i,
  /(?:不要|不用|不许|禁止|请勿|不准|不允许|无需|不需要|不必|别|不)(?:再|继续|先|实际|直接|自行|任何|做|进行){0,5}(?:修复|改动?|修改|动|改写|开发|重构|更改|执行|编辑|操作|实现|落地|写代码|跑|测试|运行|验收|补测)(?=任何|和|或|与|也|就|了|哈|哦|啊|吧|先|[.,!;。?、]|$)/,
  /(?:^|[。,.!?;])(?:先|请|暂时|这次|现在){0,3}(?:不要|不许|不允许|禁止|勿|别|不)(?:写入|修复|运行|执行|测试|补测|验收)/,
  /(?:代码|源码|文件|测试|断言|脚本|实现)(?:先|暂时)?(?:不用|不要|别|不必|不许|无需|暂不|不)(?:动|改|变|调整|运行|执行|写|跑)|(?:代码|源码|文件|测试|断言)(?:保持|维持)(?:原样|不变|现状)/,
]
const noEditsEn = [
  /\bread[ -]?only\b|\bno (?:more |new |code |file |test )*(?:changes?|edits?|tests?|testing|coding|execution|implementation|patches|modifications?)\b/i,
  /\b(?:do not|don['’]?t|must not|mustn['’]?t|never|no need to|without|avoid|not allowed to)\s+[^,.;\n]{0,60}\b(?:files?|code|source|repo|repository|workspace|working tree|worktree|tests?|assertions?|scripts?|implementation|config|anything|commands?|build|pytest|maven|gradle|npm|changes?|edits?)\b/i,
  /\b(?:do not|don['’]?t|never|without)\s+(?:edit|modify|change|implement|fix|execute|run|write|test|code)\b(?=[,.!;?]|$|\s+(?:yet|anything|or|and)\b)/i,
]
const discuss = [
  /(?:只(?:需|要|想|用)?|仅(?:需|限|做)?|先|光)(?:帮我|给我|跟我|静态|给|提|做|出|写|简单|简要|个|一份|一个|一版){0,5}(?:讨论|咨询|解释|分析|研究|查看|看看|看一下|看下|看代码|看实现|了解|核对|检查|审查|评审|评估|总结|回答|描述|聊聊|说明|思路|方案|建议|规划|设计|梳理|计划|复述|排查)/,
  /代码评审|代码审查|告诉我|给我讲|解释|分析一下|请分析|讲解|总结|梳理方案|确认一下|给个示例|给我示例|写一个示例|举(?:个|一个)?例|请说明|说明一下|比较一下|评审一下|梳理一下|介绍一下|说说|说一下|翻译|润色/,
  /(?:请|帮我|麻烦|替我)(?:看下|看看|看一下|分析|检查一下|了解|评估|列出|列一下|核实一下|回顾|概括|整理一下)/,
  /(?:写|整理|提供|补充|更新|修改|给|起草).{0,12}(?:文档|教程|周报|说明书|需求说明|回答|实施方案|技术方案|设计方案|计划书)/,
]
const ask = /如何|怎样|怎么|为什么|为啥|为何|什么|哪[些个里一张条项]|几[个次种行位]|多少|有无|有没有|何时|是否|要不要|咋办|啥意思|啥区别|哪儿|行不行/
const discussEn = [
  /(?:^|[,.!?:;\n]\s*)(?:please\s+)?(?:what|why|how|which|where|when|who|does|did|is|are|will(?! you)|would this|should|(?:can|could) (?:i|we|it|the))\b/i,
  /\b(?:explain|describe|discuss|summari[sz]e|review|outline|translate|analy[sz]e|show me|tell me|walk me through|give me an example|write documentation)\b|\b(?:plan|analysis|discussion|suggestions?|examples?|documentation) only\b/i,
]

// A polite request to perform a change is distinct from a question about
// whether a feature already exists.
const polite = /(?:能不能|能否|能|可以|可否|可不可以|方便)(?:请|麻烦)?(?:帮我|帮忙|给我|替我|为我)?(?:把|将|改成|改为|去掉|加个|添加|加上|改一下|新增|调整|设置为|修复|实现|优化|更新为|保留|隐藏|排序|让)|(?:请|麻烦|帮我|替我)(?:帮我)?(?:把|将|加上|加个|改成|改为|修复|实现|优化|新增|调整)/
const politeEn = /\b(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:add|change|implement|keep|preserve|set|fix|remove|prevent|make|update|show|hide|use|support|sort|round|display|allow|include|exclude|enable|disable|format)\b/i
const development = /实现|补测|(?:补充|补上|写|加|做|添加).{0,10}(?:测试|用例|单测|断言)|验收|修复|修正|修好|解决|优化|完善|改进|重构|改造|开发|新增|新建|增加|添加|加上|编写|支持|修改|调整|改成|改为|换成|变更|改一下|处理一下|适配|兼容|接入|重做/
const developmentEn = /\b(?:implement|fix|refactor|optimi[sz]e|enhance|improve|add tests?|test coverage|write tests?|build a|develop|integrate)\b/i
// Business statements require both a subject and a requested outcome or symptom.
const topic = /排班|班表|工时|交班|交接班|换班|值班|班次|排期|调休|考勤|补贴|工期|周期|月末|工作日|自然日|生效日|截止日|休假|请假|到期日|合同期限|账单|外币|汇兑|币种|分摊|汇款|入账|收款|结账|尾差|舍入|小数位|分机|座机|拨号|号码|收货|联系人|供应商|结算|账期|营业日|读者|研究员|分馆|借书|借阅|预约|续借|图书|逾期|审批|审核|申请人|管理员|会员|店员|操作员|订单|付款|支付|退款|优惠|运费|配送费|费用|金额|折扣|商品|发票|客户|用户|客服|商家|价格|物流|批次|货币|查询|报表|列表|导出|导入|文件|数据|表头|列名|空行|小数|空格|空白|字段|表格|筛选|备注|编号|前导零|行号|日期|时间|状态|邮箱|手机|登录|账户|权限|页面|按钮|表单|输入|输出|搜索|上传|下载|记录|名称|标题|内容|结果|菜单|明细|数值|文本|选项|标签|错误|提示|消息|通知|接口|参数|分隔符|换行|引号|注释|格式|解析|账号|列号|分组|分页|库存|快递|运单|折算|汇率|积分|单价|数量|字符|条码|编码|签名|角色|图片|文案|csv|map|json|excel/i
const outcome = /按.{1,16}(?:确定|定|核算|计算|区分)(?:补贴|倍率|系数|工时|时长)|补班.{0,8}算.{0,5}工作日|要和.{1,40}一致|只能算|按.{1,10}计算|要一致|保持一致|必须一致|不应受影响|别受影响|自动顺延|顺延至|要回退|只限|不受|拦截|放行|不可|不准|才能|不计入|上限|可以预约|可以借|需要|应该|应当|应为|应收|应付|应得|实付|收取|必须|得(?:保留|显示|按)|仅在|只在|应(?:去掉|去除|跳过|显示|保留)|原封不动|不要|不能|不允许|不得|禁止|不再|别把|自动|默认|按.{1,20}(?:排|倒序|升序|降序|分组|汇总)|倒序|升序|降序|排序|显示|展示|保留|隐藏|清空|去除|去掉|跳过|覆盖|延续|继承|维持|沿用|不变|当作|视为|原样|区分|忽略|替换|合并|拆分|分开|统一|限制|最多|至少|只允许|只准|只能|仅限|允许|禁用|启用|可见|必填|可选|包邮|免(?:运费|配送费)|满.{1,12}减|免邮|折上折|减免|四舍五入|对齐|校验|拒绝|返回|跳转|过滤|排除|带上|包含|重复了|就用|填上|改掉|加(?:个|一列)|变成|变为|设置|转为|换成|切换|固定为|为空.{0,8}(?:用|填|取)|用.+代替/
const problem = /吃掉|丢失|丢了|不见了|报错|出错|失败|失效|不生效|不对|有误|错误的|不一致|异常|重复出现|重复扣|多收|少收|多算|少算|混入|漏掉|错位|乱了|变成了|乱码|空白了|卡住|崩溃|没法|无法|不起作用|没显示|不显示|不正确|算错|显示错|没了|消失|导不出|打不开/
const workEn = /\b(?:orders?|refunds?|customers?|amounts?|invoices?|payments?|discounts?|reports?|fields?|columns?|notes?|imports?|exports?|csv|whitespace|spaces?|headers?|files?|rows?|totals?|prices?|users?|list|dates?|filters?|products?|numbers?|accounts?|addresses?|shipping|tax|checkout|records?|items?|buttons?|access|email|logs?|page|status|results?|formats?|decimal|zeros?)\b/i
const ruleEn = /\b(?:must|should|shall|need(?:s)? to|keep|preserve|apply|retain|show|display|remove|allow|prevent|hide|skip|trim|clear|include|exclude|round|format|sort|limit|use|enable|disable|free|fails?|loses?|drops?|strips?|missing|incorrect|wrong|broken|descending|ascending|duplicates?|cannot|can['’]?t|no longer)\b/i

export function businessIntent(text){
  if(typeof text!=='string'||!text.trim()||text.length>=4200)return 'other'
  const raw=text.normalize('NFKC').trim().replace(/[\u200b-\u200f\u2060\ufeff]/gu,'')
  const zh=raw.replace(/\s+/g,'')
  if(raw.split(/[,。.!?;\n]/).some(part=>cancel.test(part.trim()))||
    noEdits.some(re=>re.test(zh))||noEditsEn.some(re=>re.test(raw)))return 'read'
  // Avoid triggering on generated suggestions, quoted work or code examples.
  if(/^This is an app-generated request for a suggested next user message\.|^# Overview\s+Generate 0 to 3 hyperpersonalized suggestions|^【验收助手/.test(raw))return 'other'
  const prose=raw.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|~{3}[\s\S]*?(?:~{3}|$)/g,'').replace(/^\s*>[^\n]*/gm,'').trim()
  if(!prose)return 'other'
  const line=prose.replace(/\s+/g,'')
  if(ask.test(line)||discuss.some(re=>re.test(line))||discussEn.some(re=>re.test(prose)))return 'read'
  // Statements about earlier work and tentative ideas are not new tasks.
  if(/^(?:原来.{0,14}实现的|(?:我|我们|你|他|她|上次|之前|刚才).{0,10}(?:修好了|已(?:经)?(?:修复|修改|调整|优化)|修改过|调整过|已经生效))|(?:已(?:经)?(?:修改|修复|优化|调整)完了|感谢(?:你|你的)?(?:支持|帮助)|(?:考虑|讨论)一下(?:再|能否)|先不做|以后再说)/.test(line))return 'other'
  const request=polite.test(line)||politeEn.test(prose)
  if(!request&&/(?:[?]|吗|呢|么|嘛)[.!。?]*$|能不能|能否|可不可以/.test(line))return 'read'
  if(request||development.test(line)||developmentEn.test(prose))return 'work'
  if(topic.test(line)&&(outcome.test(line)||problem.test(line)))return 'work'
  if(workEn.test(prose)&&ruleEn.test(prose))return 'work'
  return 'other'
}
