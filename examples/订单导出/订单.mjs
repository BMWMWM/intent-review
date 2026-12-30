const orders=[
  { id:1001,dept:'市场部' },{ id:1002,dept:'市场部' },{ id:1003,dept:'市场部' },
  { id:1004,dept:'销售部' },{ id:1005,dept:'财务部' }
]
export function filter(dept){return orders.filter(row=>row.dept===dept)}
export function canExport(dept){return filter(dept).length>0}
export function exportOrders(dept){
  // 练习时把下一行替换成 const selected = filter(dept)
  const selected = orders
  return selected.map(row=>row.id+','+row.dept).join('\n')
}

