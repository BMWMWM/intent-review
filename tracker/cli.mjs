#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeSync } from 'node:fs'
import { projectRoot, relativeName, MiB } from './project.mjs'
import { codexStop, comparisonDigest, feedbackJSON, mask, send, validOrigin, validTicket } from './bridge.mjs'
import { codexSessionSources, feedbackSources, hookSources } from './setup.mjs'

const suggestionHeader = 'This is an app-generated request for a suggested next user message. The user did not write this message.'
const validId = value => typeof value === 'string' && /^[\p{L}\p{N}._:@+-]{1,128}$/u.test(value)

const help = `本轮验收接入工具。需先打开相同项目并授权来源。
  prepare --project /项目绝对路径                       发送前从标准输入读入原文，准备成功后仅输出一次性票据
  bind --project /项目绝对路径 --session 会话编号 --task 轮次编号 --ticket 票据  仅关联刚转交的同一轮需求
  origin --project /项目绝对路径 --session 会话编号 --task 轮次编号  仅供发送端通过标准输入核对已转交的业务文本
  compare --project /项目绝对路径 --session 会话编号 --task 轮次编号  仅向本机发送绑定当前轮的比对指纹
  prompt --project .                                  从标准输入分享本轮要求
  change --project . --path src/date.js               可重复指定文件
  begin --project . --run 17 --report result.xml --bind '{"requirement":"日期","test":"日期测试","paths":["src/date.js"]}'
  report --project . --run 17 --report result.xml     仅导入现有回执
  hook --source claude|qwen|codex|cursor --project /项目绝对路径   仅供用户主动配置的项目事件
可选 --session 和 --task 指明会话和任务。--bind 可重复。程序不会执行测试。`

async function stdin(limit, deadline, strict = false) {
  const chunks = []
  let size = 0
  const timer = setTimeout(() => process.stdin.destroy(new Error('输入超时。')),deadline)
  try {
    for await (const chunk of process.stdin) {
      if ((size += chunk.length) > limit) throw new Error('输入过长。')
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks)
    return strict ? new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data) : data.toString('utf8')
  } finally { clearTimeout(timer) }
}

export function fromHook(project, source, data) {
  if (!hookSources.includes(source) || !data || data.agent_id || data.subagent_id) return
  const inProject = cwd => typeof cwd === 'string' && path.isAbsolute(cwd) &&
    [project.root,project.original].includes(path.resolve(cwd))
  if (source === 'cursor') {
    const roots = data.workspace_roots
    if (!Array.isArray(roots) || roots.length !== 1 || !inProject(roots[0]) ||
        !data.conversation_id || !data.generation_id || (data.cwd && !inProject(data.cwd))) return
    const event = {source,sessionId:data.conversation_id,taskId:data.generation_id}
    if (data.hook_event_name === 'beforeSubmitPrompt') {
      const text = mask(data.prompt)
      if (text) return {...event,type:'prompt',text}
    } else if (data.hook_event_name === 'stop') {
      if (data.status === 'completed') return {...event,type:'stop',text:''}
      if (['aborted','error'].includes(data.status)) return {...event,type:'error',text:'本轮响应中断或出错，仍需核对执行结果。'}
    }
    return
  }
  if (!inProject(data.cwd) || !data.session_id || (source==='codex' && !validId(data.session_id))) return
  if (data.hook_event_name === 'SessionStart') {
    if (source !== 'codex' || data.agent_type || data.agent_transcript_path ||
        !codexSessionSources.includes(data.source)) return
    // SessionStart is not scoped to a turn. Never forward context, transcript
    // references or text attached to the initial session notification.
    return {type:'session',source,sessionId:data.session_id,sessionSource:data.source,taskId:'',text:''}
  }
  if (source === 'codex' && !validId(data.turn_id)) return
  const event = {source, sessionId:data.session_id,taskId:source === 'codex' ? data.turn_id : data.prompt_id || data.turn_id || ''}
  if (data.hook_event_name === 'UserPromptSubmit') {
    if (data.source && source === 'qwen') return
    if (source === 'codex' && typeof data.prompt === 'string') {
      const start = data.prompt.trimStart().split(/\r?\n/,5)
      if (start[0].trimEnd() === suggestionHeader) return
      // Opening a workspace may submit a background suggestions task.
      // Match its heading AND exact project, not user mentions of suggestions.
      const preview = start.slice(1).find(line=>line.trim())?.trim()
      const prefix = 'Generate 0 to 3 hyperpersonalized suggestions for what this user can do with Codex in this local project: '
      if (start[0].trimEnd()==='# Overview' && preview?.startsWith(prefix) &&
          inProject(preview.slice(prefix.length))) return
      // Never mistake a partial request (e.g. with a late read-only
      // restriction removed by clipping) for the complete user turn.
      if (!data.prompt.isWellFormed() || data.prompt.length >= 4200 ||
          Buffer.byteLength(data.prompt)>16*1024)
        return {...event,type:'error',text:'本轮原文过长或编码异常，已跳过自动处理。'}
    }
    const text = mask(source === 'qwen' ? data.submitted_prompt : data.prompt)
    if (text) return {...event, type:'prompt',text}
    return {...event,type:'error',text:'未收到可确认的本轮提交原文，请手动提供。'}
  }
  if (data.hook_event_name === 'Stop') {
    const reply = data.last_assistant_message
    if (feedbackSources.includes(source)) event.stopHookActive = data.stop_hook_active === true
    return {...event,type:'stop',...(source === 'codex' ? codexStop(reply) : {text:mask(reply)})}
  }
  if ((source !== 'codex' && data.hook_event_name === 'StopFailure') ||
      (['claude','codex'].includes(source) && data.hook_event_name === 'Interrupt'))
    return {...event,type:'error',text:'本轮响应中断或出错，仍需核对执行结果。'}
}

export async function runCli(args,{canWake,wake,canWakeComparison,canWakePlanning}={}) {
  const [type,...rest] = args
  if (!type || type === '--help' || type === 'help') { console.log(help); return 0 }
  const hook = type === 'hook'
  const receipt = ['origin','compare','prepare','bind'].includes(type)
  try {
    const str = {type:'string'}
    const {values:v,tokens} = parseArgs({args:rest,tokens:receipt,options:{
      project:str,session:str,task:str,source:str,run:str,report:str,feedback:str,
      ...(type==='bind'?{ticket:str}:{}),
      path:{...str,multiple:true},bind:{...str,multiple:true}
    }})
    if (!v.project || (hook && !path.isAbsolute(v.project))) throw new Error()
    if (v.feedback !== undefined) {
      const supported = v.feedback === 'session' ? v.source === 'codex' :
        feedbackSources.includes(v.source) && ['prompt','stop'].includes(v.feedback)
      if (!hook || !supported) throw new Error()
    }
    if (receipt) {
      const keys = tokens.map(t=>t.name)
      const expected = type==='prepare'?['project']:['project','session','task']
      if (type==='bind') expected.push('ticket')
      if (keys.length !== expected.length || !expected.every(k=>keys.includes(k)) ||
          !path.isAbsolute(v.project) || type!=='prepare'&&(!validId(v.session)||!validId(v.task)) ||
          type==='bind'&&!validTicket(v.ticket)) throw new Error()
      const project = await projectRoot(v.project)
      const scope = {source:'codex',type,requestId:type==='bind'?v.ticket:randomUUID()}
      if (type!=='prepare') Object.assign(scope,{sessionId:v.session,taskId:v.task})
      if (type==='bind') {
        // Never wake or read stdin. Only the same running listener can
        // consume a ticket, regardless of the age of the local grant.
        if (await send(project,scope) !== 'ok') throw new Error()
        return 0
      }
      // Only a signed, project-specific opt-in may wake the corresponding path.
      // A refusal, slow response or unsafe path is final. Never resend a body.
      const probe = () => send(project,{...scope,probe:true})
      let ready
      try { ready = await probe() }
      catch (err) {
        const approve=type==='compare'?canWakeComparison:type==='prepare'?canWakePlanning:null
        if (!['ENOENT','ECONNREFUSED'].includes(err.code) ||
            typeof approve !== 'function' || typeof wake !== 'function' ||
            await approve(project) !== true || await wake(project) !== true) throw err
        ready = await probe()
      }
      if (ready !== 'ok') throw new Error()
      const input = await stdin(16*1024,2500,true)
      if (!validOrigin(input)) throw new Error()
      const text = type === 'compare' ? comparisonDigest(project.worktree,v.session,v.task,input) : input
      if (await send(project,{...scope,probe:false,text}) !== 'ok') throw new Error()
      if (type==='prepare') {
        writeSync(1,scope.requestId)
        return 0
      }
      console.log(type === 'compare' ? '本轮比对指纹已接收。' : '发送端回执已接收，仅用于核对本轮内容。')
      return 0
    }
    const project = await projectRoot(v.project)
    let event, needsWake = false
    // The client can still invoke its script after app-side revocation.
    // Check the specific project and source before consuming prompt input.
    if (hook || type === 'prompt') {
      const source = hook ? v.source : 'manual'
      if (hook && !hookSources.includes(source)) return 0
      try {
        if (await send(project,{source,type:'available'}) !== 'ready') throw new Error()
      } catch (err) {
        // Never consume a prompt on explicit refusal, timeout, unsafe socket
        // paths or a failed native grant check. Only retry the availability
        // probe; the actual event is never retransmitted.
        if (source !== 'codex' || v.feedback === 'stop' ||
            !['ENOENT','ECONNREFUSED'].includes(err.code) ||
            typeof canWake !== 'function' || typeof wake !== 'function' ||
            await canWake(project) !== true) throw err
        needsWake = true
      }
    }
    if (hook) {
      event = fromHook(project,v.source,JSON.parse(await stdin(MiB,1500,v.source==='codex')))
      if (!event) return 0
      if (v.feedback && event.type !== v.feedback && !(event.type === 'error' && v.feedback !== 'session')) return 0
      if (needsWake) {
        if (!['prompt','session'].includes(event.type) || await wake(project,Object.freeze(event)) !== true) return 0
        if (await send(project,{source:v.source,type:'available'}) !== 'ready') return 0
      }
      const received = await send(project,event)
      if (feedbackSources.includes(v.source) && event.type !== 'error' && received.startsWith('{')) {
        const json = feedbackJSON(event.type,JSON.parse(received))
        // Electron exits immediately after runCli. Flush only a checked
        // envelope to the private pipe provided by the managed shell command.
        if (v.feedback) writeSync(3,'IR:'+json)
        else if (json !== '{}') writeSync(1,json+'\n')
      }
      return 0
    }
    if (v.source || !['prompt','change','begin','report'].includes(type)) throw new Error()
    event = {type,source:'manual',sessionId:v.session,taskId:v.task,runId:v.run}
    if (type === 'prompt') event.text = mask(await stdin(32*1024,120000))
    if (type === 'change') event.paths = v.path.map(name => relativeName(project,name))
    if (type === 'begin' || type === 'report') {
      if (!v.run) throw new Error()
      event.reportPath = relativeName(project,v.report)
      if (type === 'begin') event.bindings = (v.bind || []).map(value => JSON.parse(value))
      else if (v.bind) throw new Error()
    }
    const result = await send(project,event)
    const messages = {
      ok:'本轮记录已接收。', begin:'已登记受测文件。请自行运行测试，然后提交回执。',
      confirmed:'已接收回执，起止快照一致。请在验收助手中核对用例和实际结果。',
      unknown:'已接收回执，受测版本尚未确认。', duplicate:'该次执行已接收，无需重复提交。'
    }
    if (!Object.hasOwn(messages,result)) throw new Error()
    console.log(messages[result])
    return 0
  } catch {
    if (hook) return 0
    console.error('未能接收。请检查所选项目、来源授权、执行编号、文件范围与参数。用 --help 查看示例。')
    return 1
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href &&
    !process.versions.electron) process.exitCode = await runCli(process.argv.slice(2))
