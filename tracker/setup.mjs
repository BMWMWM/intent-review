// The caller has already quoted the host command. Only a known source and the
// fixed, selected project are appended. No event fields reach a shell.
export const hookSources = Object.freeze(['claude','qwen','codex','cursor'])
// Receipts before template 3 had no version. Keep exact old definitions for
// comparison only, including the original boolean legacy argument (v0.1).
export const standardTemplate = 4
export const hookTemplate = 5
export const planningTemplate = 6
export const feedbackSources = Object.freeze(['codex','claude'])
export const codexSessionSources = Object.freeze(['startup','resume','clear','compact','fork'])
const quote = text => "'" + text.replaceAll("'", "'\\''") + "'"
export function setup(source, root, command, template = standardTemplate) {
  if (!hookSources.includes(source) || !root || !command || !root.startsWith('/') ||
      /[\r\n\0]/.test(root + command)) throw new Error('请先选择项目和本机客户端。')
  const line = command + ' hook --source ' + source + ' --project ' + quote(root)
  // The desktop prompt hook expects an explicit non-blocking JSON response.
  // Keep the helper's stdout/stderr out of client context even if it fails.
  const quiet = '(' + line + ') >/dev/null 2>&1 || :'
  const respond = response => '(' + line + ') >/dev/null 2>&1 || :; printf \'%s\\n\' ' + quote(JSON.stringify(response))
  // fd 3 is the only channel allowed to carry validated JSON. Discard all
  // Electron stdout/stderr, including startup warnings. No eval or interpolation
  // of hook input. A missing, old or failing application always yields {}.
  const feedback = type => 'ir_reply=$(' + line + ' --feedback ' + type +
    ' 3>&1 >/dev/null 2>&1) || ir_reply=; case "$ir_reply" in IR:*) printf \'%s\\n\' "${ir_reply#IR:}";; *) printf \'{}\\n\';; esac'
  if (source === 'cursor') {
    const entry = response => [{ command:respond(response), timeout:4, failClosed:false }]
    return JSON.stringify({version:1,hooks:{beforeSubmitPrompt:entry({continue:true}),stop:entry({})}},null,2)
  }
  const events = ['UserPromptSubmit','Stop']
  if (source !== 'codex') events.push('StopFailure')
  if (source === 'claude' || source === 'codex') events.push('Interrupt')
  const planning = template === planningTemplate && source === 'codex'
  const sessions = planning || template === hookTemplate && source === 'codex'
  if (sessions) events.push('SessionStart')
  return JSON.stringify({hooks:Object.fromEntries(events.map(event => {
    const stop = source === 'codex' && event === 'Stop'
    if ([standardTemplate,hookTemplate,planningTemplate].includes(template) && feedbackSources.includes(source) &&
        ['UserPromptSubmit','Stop','SessionStart'].includes(event)) {
      const type = event === 'SessionStart' ? 'session' : event === 'Stop' ? 'stop' : 'prompt'
      // V6 only extends the prompt hook. Existing native receipts and
      // ordinary connections must still match their original definitions.
      const timeout = planning && type === 'prompt' ? 110 :
        type === 'stop' ? (sessions?330:155) : (sessions?12:4)
      return [event,[{hooks:[{type:'command',command:feedback(type),async:false,timeout}]}]]
    }
    // Receipt matching must reproduce the earlier one-way templates exactly.
    return [event, [{hooks:[{
      type:'command',command:stop ? respond({}) : (template === true ? line : quiet),
      async:!stop || template === true || template === 2,
      timeout:source === 'codex' && event === 'Interrupt' ? 3 : 4
    }]}]]
  }))},null,2)
}
