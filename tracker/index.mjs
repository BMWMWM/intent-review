import { randomUUID } from 'node:crypto'
import { digest, MiB, projectRoot, relativeName, reportFile, scan } from './project.mjs'
import { codexStop, feedbackJSON, feedbackLimits, listen, mask, validOrigin, validTicket, sources as allowedSources } from './bridge.mjs'
import { codexSessionSources, feedbackSources } from './setup.mjs'

const receiptType = type => ['origin','compare','prepare','bind'].includes(type)
const invalid = () => { throw new Error('无效的本轮记录或未获授权。') }
function id(value) {
  if (value == null || value === '') return ''
  if (typeof value !== 'string' || !/^[\p{L}\p{N}._:@+-]{1,128}$/u.test(value)) invalid()
  return value
}
function unique(values, max) {
  if (!Array.isArray(values) || values.length > max) invalid()
  return [...new Set(values)]
}

function bindingsFor(project, state, raw) {
  if (!Array.isArray(raw) || raw.length > 80) invalid()
  return raw.map(binding => {
    const { requirement, test } = binding
    if (![requirement,test].every(field => typeof field === 'string' && field.trim() &&
      field.length <= 1024 && mask(field) === field)) invalid()
    const paths = unique(binding.paths,80).map(file => relativeName(project,file))
    if (!paths.length || paths.some(file => !Object.hasOwn(state.files,file))) invalid()
    return {requirement,test,paths}
  })
}

export async function openTracker(root, onUpdate, options = {}) {
  const {signal} = options
  signal?.throwIfAborted()
  const project = await projectRoot(root)
  signal?.throwIfAborted()
  const cache = new Map(), pending = new Map(), runs = new Map(), events = []
  let inbox = [], hookRefresh = false
  const interval = options.intervalMs === 0 ? 0 : Math.max(2000,Number(options.intervalMs) || 3000)
  let reports = unique(options.reports ?? [],12)
  let expected=new Set()
  let sources = new Set()
  let stop, closed = false, timer, epoch = 0, lastDigest, base, bridgeWarning = false
  let eventSize = 0, dropped = false, lastState
  let queue = Promise.resolve()
  const waiting = new Map(), probes = new Map()
  // A fingerprint preflight is single-use even if the entire request pair is
  // replayed. Retain only opaque tickets, never the content or its digest.
  const comparisonTickets = new Map(), preparationTickets = new Map(), prepared = new Map()
  const allowed = source => !closed && sources.has(source)
  function serialize(work) {
    const revision = epoch
    const guard = () => { if (closed || revision !== epoch) invalid() }
    const action = queue.then(() => { guard(); return work(guard) })
    queue = action.catch(() => {})
    return action
  }

  function append(event) {
    const size = Buffer.byteLength(JSON.stringify(event))
    events.push(event)
    eventSize += size
    while (events.length > 250 || eventSize > 16*MiB) {
      const removed = events.shift()
      eventSize -= Buffer.byteLength(JSON.stringify(removed))
      dropped = true
    }
  }

  async function collect(guard) {
    const warnings = new Set()
    const warn = message => warnings.add(message)
    if (bridgeWarning) warn('此项目暂时不能接收本机事件，请检查是否在另一个窗口接收，仍可单独导入回执。')
    if (dropped) warn('本轮事件较多，仅保留最近的部分记录。')
    let state
    try {
      state = await scan(project,cache,base,guard,warn)
      guard()
      if (!base && state.complete) base = new Map(Object.entries(state.files))
    } catch {
      guard()
      warn('工作目录已变化或无法读取，请重新选择项目。')
      state = {root:project.root,worktree:project.worktree,git:false,branch:'',commit:'',snapshot:'',complete:false,files:{},changes:[]}
    }
    const selected = [],pendingReports=[]
    let total = 0
    for (const file of reports) {
      guard()
      try {
        const report = await reportFile(project,file,guard)
        if ((total += Buffer.byteLength(report.xml)) > 8*MiB) { warn('已选回执总量超过 8 MB，部分回执未读取。'); break }
        selected.push(report)
        expected.delete(file)
      } catch (err) {
        guard()
        // A new destination does not exist until the first run publishes it.
        // A malformed file, blocked path or deleted previous report is different.
        if(err.code==='ENOENT'&&expected.has(file))pendingReports.push(file)
        else {
          expected.delete(file)
          warn('部分回执未获授权、已移除或格式不支持。请检查项目内的普通 JUnit 文件，单份不超过 2 MB。')
        }
      }
    }
    guard()
    return {...state,listening:!!stop && sources.size>0,reports:selected,pendingReports,warnings:[...warnings],events:events.slice(),checkedAt:new Date().toISOString()}
  }

  function publish(state, force) {
    const key = digest(JSON.stringify([state.snapshot,state.complete,state.changes,state.warnings,state.pendingReports,
      state.reports.map(r => [r.path,r.hash,r.mtimeMs]),state.events.map(e => e.id)]))
    lastState = state
    if (force || key !== lastDigest) {
      lastDigest = key
      onUpdate(state)
    }
    return state
  }
  function refresh(force = true) {
    if (closed) return Promise.resolve(undefined)
    const revision = epoch
    return serialize(async guard => {
      // Only publish notifications covered by a scan started after arrival.
      // If this scan is cancelled, the next authorized refresh still has them.
      hookRefresh = false
      const through = inbox.at(-1)
      const state = await collect(guard)
      guard()
      if (through) {
        for (const event of inbox.splice(0,inbox.indexOf(through)+1)) {
          append({...event,snapshot:state.snapshot})
        }
        state.events = events.slice()
      }
      return publish(state,force)
    }).catch(err => { if (!closed && force && revision === epoch) throw err })
  }

  async function evidence(data,event,state,guard) {
    if (event.source !== 'manual' || !event.runId) invalid()
    const name = relativeName(project,data.reportPath)
    if (!/\.xml$/i.test(name)) invalid()
    const key = JSON.stringify([event.sessionId,event.taskId,event.runId])
    let report
    try {
      report = await reportFile(project,name,guard)
    } catch (err) {
      if (data.type !== 'begin' || err.code !== 'ENOENT') throw err
    }
    guard()
    if (data.type === 'begin') {
      if (pending.size >= 64 || runs.has(key) || pending.has(key) || !state.complete) invalid()
      const bindings = bindingsFor(project,state,data.bindings)
      const paths = [...new Set(bindings.flatMap(b => b.paths))]
      const files = Object.fromEntries(paths.map(file => [file,state.files[file]]))
      pending.set(key,{name,bindings,paths,files,snapshot:state.snapshot,at:Date.now(),
        hash:report?.hash,mtimeMs:report?.mtimeMs})
      return 'begin'
    }
    if (!report) invalid()
    if (runs.has(key)) {
      const old = runs.get(key)
      if (old !== report.hash) invalid()
      return 'duplicate'
    }
    const start = pending.get(key)
    if (start && start.name !== name) invalid()
    const changed = report.hash !== start?.hash || report.mtimeMs !== start?.mtimeMs
    const confirmed = Boolean(start && start.paths.length && state.complete &&
      state.snapshot === start.snapshot && changed && report.mtimeMs >= start.at - 1 &&
      report.mtimeMs <= Date.now() + 1 && start.paths.every(file => state.files[file] === start.files[file]))
    Object.assign(event,{report,confirmedVersion:confirmed,complete:confirmed,snapshot:start?.snapshot || '',
      startedAt:start ? new Date(start.at).toISOString() : '',
      paths:start?.paths || [],files:start?.files || {},bindings:start?.bindings || []})
    pending.delete(key)
    runs.set(key,report.hash)
    if (runs.size > 2000) runs.delete(runs.keys().next().value)
    return confirmed ? 'confirmed' : 'unknown'
  }

  // The renderer queue never waits for a test. Native feedback has a separate
  // deadline and is abandoned on revocation, including a rapid off/on cycle.
  async function feedback(event) {
    const {source,type} = event
    if (typeof options.feedback !== 'function' || !feedbackSources.includes(source) ||
        (type!=='prepare' && (!event.sessionId || source==='codex' && type!=='session' && !event.taskId)))
      return receiptType(type) ? 'invalid' : 'ok'
    const readonly = Object.freeze({...event,files:Object.freeze({}),
      paths:Object.freeze([]),bindings:Object.freeze([])})
    const task = Promise.resolve().then(() => allowed(source) ? options.feedback(readonly) : null)
      .catch(() => null)
    if (type === 'error') return 'ok'
    let release
    const cancel = new Promise(resolve => { release = () => resolve(null) })
    waiting.set(release,source)
    const timer = setTimeout(release,feedbackLimits(source,type,event.probe).callback)
    timer.unref()
    try {
      const response = await Promise.race([task,cancel])
      if (receiptType(type)) return allowed(source) && response === true ? 'ok' : 'invalid'
      return allowed(source) ? feedbackJSON(type,response) : '{}'
    } catch { return '{}' }
    finally { clearTimeout(timer); waiting.delete(release) }
  }

  async function receive(data) {
    const {type,source} = data
    if (receiptType(type)) {
      const {sessionId,taskId,requestId,probe} = data
      if (source !== 'codex' || !allowed(source)) invalid()
      if (type === 'bind') {
        if (!validTicket(requestId) || !id(sessionId) || !id(taskId) || Object.keys(data).length !== 6) invalid()
        // Consume before awaiting the native controller. A failed, late or
        // concurrent attempt must not associate a different conversation.
        const expires=prepared.get(requestId), revision=epoch
        if (!prepared.delete(requestId) || expires<=Date.now()) invalid()
        const result=await feedback({id:randomUUID(),type,source,sessionId,taskId,requestId,
          worktree:project.worktree,at:new Date().toISOString()})
        if (result!=='ok' || revision!==epoch || !allowed(source)) invalid()
        return 'ok'
      }
      const preparing=type==='prepare'
      const validBody = type === 'compare' ? typeof data.text === 'string' && /^[a-f0-9]{64}$/.test(data.text) : validOrigin(data.text)
      if (preparing ? !validTicket(requestId) :
          !id(sessionId) || !id(taskId) || typeof requestId !== 'string' ||
          !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(requestId)) invalid()
      if (typeof probe !== 'boolean' ||
          Object.keys(data).length !== (preparing ? 5 : 7) + (probe ? 0 : 1) ||
          (probe ? Object.hasOwn(data,'text') : !validBody)) invalid()
      // Bind the CLI's text-free preflight to a single submission. Never put
      // this comparison-only data in the project event queue or scan history.
      const key = JSON.stringify([type,source,project.worktree,sessionId,taskId,requestId])
      // A newly opened listener can answer before the native grant has
      // restored its report. Pin the ticket to the post-restore revision,
      // but never carry a request across a source change or a reconnect.
      if ((preparing || type === 'compare') && probe && options.beforeComparison) {
        const admission = sources
        let timer
        try {
          await Promise.race([options.beforeComparison(),new Promise((_,reject)=>{
            timer=setTimeout(reject,preparing?4000:1800)
          })])
        } finally { clearTimeout(timer) }
        if (closed || sources !== admission || !allowed(source)) invalid()
      }
      const now = Date.now(),revision = epoch
      for (const [k,expires] of probes) if (expires <= now) probes.delete(k)
      if ((preparing || type === 'compare') && probe) {
        const tickets=preparing?preparationTickets:comparisonTickets
        for (const [nonce,expires] of tickets) if (expires <= now) tickets.delete(nonce)
        if (tickets.has(requestId) || tickets.size >= 256) invalid()
        tickets.set(requestId,now+20*60*1000)
      }
      if (!probe && !probes.delete(key)) invalid()
      const payload=preparing ? {requestId,...(probe?{}:{text:data.text})}
        : {sessionId,taskId,text:probe?'':data.text}
      const result = await feedback({id:randomUUID(),type,source,probe,...payload,
        worktree:project.worktree,at:new Date().toISOString()})
      if (result !== 'ok' || revision !== epoch || !allowed(source)) invalid()
      if (probe) {
        probes.set(key,Date.now()+5000)
        if (probes.size>64) probes.delete(probes.keys().next().value)
      } else if (preparing) {
        const completed=Date.now()
        for(const [nonce,expires] of prepared) if(expires<=completed) prepared.delete(nonce)
        prepared.set(requestId,completed+5*60*1000)
      }
      return 'ok'
    }
    if (type === 'session') {
      if (source !== 'codex' || !allowed(source) || !id(data.sessionId) ||
          !codexSessionSources.includes(data.sessionSource)) invalid()
      // Guidance only. No renderer event, scan, turn state or evidence.
      return feedback({id:randomUUID(),type,source,sessionId:data.sessionId,sessionSource:data.sessionSource,
        worktree:project.worktree,taskId:'',text:'',at:new Date().toISOString()})
    }
    if (!allowed(source) || !['stop','prompt','error','begin','change','report'].includes(type)) invalid()
    if (source !== 'manual' && !['prompt','stop','error'].includes(type)) invalid()
    if (source === 'codex' && type === 'prompt' && (typeof data.text!=='string' ||
        !data.text.isWellFormed() || data.text.length>=4200 || Buffer.byteLength(data.text)>16*1024)) invalid()
    const event = {
      id:randomUUID(),type,source,sessionId:id(data.sessionId),taskId:id(data.taskId),runId:id(data.runId),
      at:new Date().toISOString(),worktree:project.worktree,snapshot:'',files:{},
      text:mask(data.text),paths:[],bindings:[],confirmedVersion:false,complete:false
    }
    if (type === 'prompt' && !event.text) invalid()
    if (feedbackSources.includes(source)) event.stopHookActive = type === 'stop' && data.stopHookActive === true
    if (source === 'codex' && type === 'stop' && event.sessionId && event.taskId && data.proposed) {
      const {proposed} = codexStop(event.text)
      if (proposed && proposed === data.proposed) event.proposed = proposed
    }
    if (source !== 'manual') {
      // Multiple hooks arriving during the same scan share one subsequent refresh.
      inbox.push(event)
      if (inbox.length > 250) { inbox.shift(); dropped = true }
      if (!hookRefresh) { hookRefresh = true; void refresh(false) }
      return feedback(event)
    }
    return serialize(async guard => {
      const state = await collect(guard)
      guard()
      event.snapshot = state.snapshot
      let result = 'ok'
      if (type === 'begin' || type === 'report') {
        result = await evidence(data,event,state,guard)
        guard()
        if (result === 'begin' || result === 'duplicate') return result
      } else if (type === 'change') {
        event.paths = unique(data.paths,80).map(file => relativeName(project,file))
        if (!event.paths.length || event.paths.some(file => !Object.hasOwn(state.files,file))) invalid()
        event.files = Object.fromEntries(event.paths.map(p => [p,state.files[p]]))
      }
      append(event)
      publish({...state,events:events.slice()},true)
      return result
    })
  }

  // Source changes invalidate a queued scan immediately. Listener creation is
  // shared across consecutive toggles to avoid competing socket owners.
  let opening
  async function setSources(values) {
    const next = new Set(unique(values,allowedSources.length))
    for (const value of next) if (!allowedSources.includes(value)) invalid()
    ++epoch
    probes.clear()
    prepared.clear()
    if (!next.has('manual')) pending.clear()
    for (const [release,source] of waiting) if (!next.has(source)) release()
    inbox = inbox.filter(event => next.has(event.source))
    sources = next
    bridgeWarning = false
    if (!next.size && stop) { stop(); stop = undefined }
    if (next.size && !closed && !stop) {
      opening ??= listen(project,allowed,receive).then(shutdown => {
        if (closed || !sources.size) shutdown()
        else stop = shutdown
      }).catch(() => { bridgeWarning = !!sources.size }).finally(() => { opening = undefined })
      await opening
    }
    return refresh()
  }

  function setReports(values,{expectNew=false}={}) {
    const next=unique(values,12)
    const known=new Set(lastState?.reports?.map(r=>r.path))
    expected=new Set(expectNew?next.filter(file=>!known.has(file)):[])
    reports=next
    ++epoch
    probes.clear()
    prepared.clear()
    return refresh()
  }
  function close() {
    if (closed) return
    closed = true
    comparisonTickets.clear()
    preparationTickets.clear()
    prepared.clear()
    signal?.removeEventListener('abort',close)
    ++epoch
    probes.clear()
    clearTimeout(timer)
    for (const release of waiting.keys()) release()
    stop?.()
    cache.clear()
    sources.clear()
    pending.clear()
    runs.clear()
    inbox.length = 0
    events.length = 0
    base = lastState = undefined
  }
  function schedule() {
    if (!interval || closed) return
    timer = setTimeout(async () => {
      await refresh(false)
      schedule()
    },interval)
    timer.unref()
  }
  signal?.addEventListener('abort',close,{once:true})
  try { await setSources(options.sources || []); signal?.throwIfAborted(); schedule() }
  catch (err) { close(); throw err }
  return {close,refresh,setSources,setReports,get state() { return lastState }}
}
