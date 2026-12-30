import {filter,canExport,exportOrders} from './订单.mjs'
import {writeFile,rename} from 'node:fs/promises'
const items=[
 ['列表只显示市场部',filter('市场部').map(x=>x.id).join('、')==='1001、1002、1003','筛选未生效'],
 ['导出保留部门筛选',exportOrders('市场部')==='1001,市场部\n1002,市场部\n1003,市场部','导出结果与目标部门不一致'],
 ['空结果禁用导出',!canExport('采购部'),'采购部无订单，导出仍可用']
]
const failed=items.filter(x=>!x[1]).length
const xml=`<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="订单" tests="3" failures="${failed}" timestamp="${new Date().toISOString()}">
${items.map(([name,ok,msg])=>'  <testcase name="'+name+'">'+(ok?'':'<failure message="'+msg+'"/>')+'</testcase>').join('\n')}
</testsuite>
`
const tmp=new URL('.结果-'+process.pid+'.xml',import.meta.url)
await writeFile(tmp,xml,{flag:'wx'})
await rename(tmp,new URL('结果.xml',import.meta.url))
console.log(`已写入同目录的结果.xml。共 3 项，${failed} 项未通过。`)
process.exitCode=failed?1:0

