// User-wide ("global") layout: relocate the per-project adapters into each host's
// home-directory configuration, and merge hook entries into files the user owns.
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

// Claude Code is global through its native plugin, so it has no adapter here.
export const GLOBAL_PLATFORMS = ['codex', 'opencode', 'copilot', 'cursor']
const DEFAULT_DIRS = { codex: '.codex', copilot: '.copilot', opencode: '.config/opencode' }
const SKILL = '.agents/skills/agentic-sdlc/SKILL.md'
const slash = path => path.split(sep).join('/')

// Honor CODEX_HOME / COPILOT_HOME / XDG_CONFIG_HOME, but never write outside home.
export function hostDirs(env = {}, home = homedir()) {
  const overrides = {
    codex: env.CODEX_HOME,
    copilot: env.COPILOT_HOME,
    opencode: env.XDG_CONFIG_HOME && join(env.XDG_CONFIG_HOME, 'opencode')
  }
  const dirs = { ...DEFAULT_DIRS }
  for (const [host, value] of Object.entries(overrides)) {
    if (!value) continue
    const rel = relative(home, resolve(home, value))
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
      throw new Error(`Global install needs the ${host} config directory inside ${home}: ${value}`)
    }
    dirs[host] = slash(rel)
  }
  return dirs
}

export const isHookFile = path => /(^|\/)hooks\.json$/.test(slash(path))

function hookFiles(platforms, engine, dirs) {
  const command = host => `node "${engine}/scripts/sdlc-hook-bridge.mjs" ${host} --global`
  const json = value => JSON.stringify(value, null, 2) + '\n'
  const files = new Map()
  if (platforms.includes('codex')) files.set(`${dirs.codex}/hooks.json`, json({
    hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: command('codex'), timeout: 10 }] }] }
  }))
  if (platforms.includes('copilot')) files.set(`${dirs.copilot}/hooks/agentic-sdlc.json`, json({
    version: 1, hooks: { preToolUse: [{ type: 'command', command: command('copilot'), timeoutSec: 10 }] }
  }))
  if (platforms.includes('cursor')) files.set('.cursor/hooks.json', json({
    version: 1,
    hooks: {
      preToolUse: [{ command: command('cursor'), matcher: 'Write|Edit|Delete|MCP:.*', failClosed: true }],
      beforeShellExecution: [{ command: command('cursor-shell'), failClosed: true }]
    }
  }))
  if (platforms.includes('opencode')) {
    const bridge = pathToFileURL(`${engine}/scripts/sdlc-hook-bridge.mjs`).href
    files.set(`${dirs.opencode}/plugins/agentic-sdlc-policy.js`, `// OpenCode user-wide plugin. Publication is gated only inside SDLC projects.
import { evaluateHook, globalScopeDecision } from ${JSON.stringify(bridge)}

export const AgenticSdlcPolicy = async ({ directory } = {}) => ({
  'tool.execute.before': async (input, output) => {
    const args = output?.args ?? input?.args ?? {}
    const result = evaluateHook('opencode', { tool_name: input?.tool, tool_input: args })
    const decision = globalScopeDecision(result.decision, { cwd: args.workdir ?? directory })
    if (decision) {
      throw new Error(decision.reason + (decision.decision === 'ask'
        ? ' Run this sensitive action manually after explicit human approval.' : ''))
    }
  }
})
`)
  }
  return files
}

export function globalEntrypoints(platforms, projectFiles, { target, dirs = DEFAULT_DIRS }) {
  if (platforms.includes('claude')) {
    throw new Error('Claude Code installs globally as a plugin: claude plugin install agentic-sdlc@agentic-sdlc-marketplace --scope user')
  }
  const engine = slash(resolve(target, '.agentic-sdlc'))
  if (/["'`$\\\r\n]/.test(engine)) throw new Error(`Unsupported characters in install path: ${engine}`)
  const rewrite = text => text
    .replace('This repository includes a vendored, agent-independent SDLC engine in `.agentic-sdlc/`.',
      'The agent-independent SDLC engine is installed for the current user in `.agentic-sdlc/`. Lifecycle evidence belongs to the current repository.')
    // One pass: the engine path itself contains ".agentic-sdlc" and must not be rewritten again.
    .replace(/node \.agentic-sdlc\/scripts\/sdlc-state\.mjs|\.agentic-sdlc/g,
      match => match.startsWith('node ') ? `node "${engine}/scripts/sdlc-state.mjs"` : engine)
  const moves = [
    ['.codex/agents/', `${dirs.codex}/agents/`],
    ['.opencode/agents/', `${dirs.opencode}/agents/`],
    ['.opencode/commands/', `${dirs.opencode}/commands/`],
    ['.github/agents/', `${dirs.copilot}/agents/`],
    ['.cursor/agents/', '.cursor/agents/'],
    [SKILL, SKILL]
  ]
  const files = new Map()
  let skill
  for (const [path, content] of projectFiles) {
    // Hook manifests are regenerated below; the Copilot prompt and Cursor rule become skills.
    if (/hooks\.json$|^\.github\/hooks\/|^\.opencode\/plugins\//.test(path)) continue
    if (path === '.github/prompts/sdlc.prompt.md' || path === '.cursor/rules/agentic-sdlc.mdc') {
      const body = content.slice(content.indexOf('\n---\n') + 5)
      skill = rewrite(`---\nname: agentic-sdlc\ndescription: Run the seven-phase Agentic SDLC workflow with durable state and approval gates.\n---\n${body}`)
      files.set(path.startsWith('.cursor/') ? '.cursor/skills/agentic-sdlc/SKILL.md' : SKILL, skill)
      continue
    }
    const move = moves.find(([from]) => path.startsWith(from))
    if (!move) throw new Error(`No global location for: ${path}`)
    files.set(move[1] + path.slice(move[0].length), rewrite(content))
  }
  for (const [path, content] of hookFiles(platforms, engine, dirs)) files.set(path, content)
  return files
}

const isOurs = entry => JSON.stringify(entry).includes('/.agentic-sdlc/scripts/sdlc-hook-bridge.mjs')
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function parseHooks(text) {
  const value = JSON.parse(String(text))
  if (!isObject(value) || (value.hooks !== undefined && (!isObject(value.hooks) ||
      !Object.values(value.hooks).every(Array.isArray)))) throw new Error('Unrecognized hooks file layout')
  return value
}

function select(hooks = {}, keep) {
  const result = {}
  for (const [event, entries] of Object.entries(hooks)) {
    const chosen = entries.filter(keep)
    if (chosen.length) result[event] = chosen
  }
  return result
}

// 'managed' (our entries, intact) | 'absent' (none of ours) | 'modified'
export function hookState(actual, wanted) {
  let current
  try { current = parseHooks(actual) } catch { return 'modified' }
  const ours = select(current.hooks, isOurs)
  if (!Object.keys(ours).length) return 'absent'
  return isDeepStrictEqual(ours, parseHooks(wanted).hooks) ? 'managed' : 'modified'
}

export function mergeHooks(actual, wanted) {
  const current = parseHooks(actual)
  const next = parseHooks(wanted)
  const hooks = select(current.hooks, entry => !isOurs(entry))
  for (const [event, entries] of Object.entries(next.hooks)) hooks[event] = [...(hooks[event] ?? []), ...entries]
  return JSON.stringify({ ...next, ...current, hooks }, null, 2) + '\n'
}

// Returns null when nothing but boilerplate would remain, so the file can be removed.
export function stripHooks(actual) {
  const current = parseHooks(actual)
  const hooks = select(current.hooks, entry => !isOurs(entry))
  const extra = Object.keys(current).filter(key => !['version', 'hooks'].includes(key))
  if (!Object.keys(hooks).length && !extra.length) return null
  return JSON.stringify({ ...current, hooks }, null, 2) + '\n'
}
