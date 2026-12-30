// The caller has already quoted the host command. Only a known source and the
// fixed, selected project are appended. No event fields reach a shell.
export const hookSources = Object.freeze(['claude','qwen','codex','cursor'])
const quote = text => "'" + text.replaceAll("'", "'\\''") + "'"
export function setup(source, root, command, legacy = false) {
  if (!hookSources.includes(source) || !root || !command || !root.startsWith('/') ||
      /[\r\n\0]/.test(root + command)) throw new Error('请先选择项目和本机客户端。')
  const line = command + ' hook --source ' + source + ' --project ' + quote(root)
  // The desktop prompt hook expects an explicit non-blocking JSON response.
  // Keep the helper's stdout/stderr out of client context even if it fails.
  const quiet = '(' + line + ') >/dev/null 2>&1 || :'
  const respond = response => '(' + line + ') >/dev/null 2>&1 || :; printf \'%s\\n\' ' + quote(JSON.stringify(response))
  if (source === 'cursor') {
    const entry = response => [{ command:respond(response), timeout:4, failClosed:false }]
    return JSON.stringify({version:1,hooks:{beforeSubmitPrompt:entry({continue:true}),stop:entry({})}},null,2)
  }
  const events = ['UserPromptSubmit','Stop']
  if (source !== 'codex') events.push('StopFailure')
  if (source === 'claude' || source === 'codex') events.push('Interrupt')
  return JSON.stringify({hooks:Object.fromEntries(events.map(event => [
    event, [{hooks:[{
      type:'command',command:source === 'codex' && event === 'Stop' ? respond({}) : (legacy ? line : quiet),
      async:true,timeout:source === 'codex' && event === 'Interrupt' ? 3 : 4
    }]}]
  ]))},null,2)
}
