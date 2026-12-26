import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { install, parseArgs } from '../scripts/sdlc-install.mjs'
import { diagnose } from '../scripts/sdlc-doctor.mjs'
import { uninstall } from '../scripts/sdlc-uninstall.mjs'
import { upgrade } from '../scripts/sdlc-upgrade.mjs'
import { GLOBAL_PLATFORMS } from '../scripts/sdlc-global.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const USER_HOOK = { command: 'echo mine' }

function fixture(fn) {
  const root = mkdtempSync(join(tmpdir(), 'agentic-global-'))
  const home = join(root, 'home')
  mkdirSync(home)
  const options = (...extra) => parseArgs(['--scope', 'global', '--target', home, ...extra], {})
  const read = path => readFileSync(join(home, path), 'utf8')
  try { fn({ root, home, options, read }) } finally { rmSync(root, { recursive: true, force: true }) }
}

function userCursorHooks(home) {
  mkdirSync(join(home, '.cursor'), { recursive: true })
  writeFileSync(join(home, '.cursor/hooks.json'),
    JSON.stringify({ version: 1, hooks: { beforeShellExecution: [USER_HOOK] } }))
}

test('global scope defaults to home and every host except Claude Code', () => {
  const parsed = parseArgs(['--scope', 'global'], {})
  assert.deepEqual(parsed.platforms, GLOBAL_PLATFORMS)
  assert.throws(() => parseArgs(['--scope', 'user']), /Invalid scope/)
  assert.throws(() => parseArgs(['--scope', 'global'], { CODEX_HOME: '/elsewhere' }), /inside/)
  fixture(({ options }) => assert.throws(() => install(options('--platforms', 'claude')), /plugin install/))
})

test('global install uses user directories and absolute engine paths', () => fixture(({ home, options, read }) => {
  install(options())
  for (const path of ['.agents/skills/agentic-sdlc/SKILL.md', '.codex/hooks.json',
    '.config/opencode/commands/sdlc.md', '.config/opencode/plugins/agentic-sdlc-policy.js',
    '.copilot/hooks/agentic-sdlc.json', '.cursor/skills/agentic-sdlc/SKILL.md',
    '.agentic-sdlc/scripts/sdlc-state.mjs']) assert.ok(existsSync(join(home, path)), path)
  assert.equal(existsSync(join(home, '.github')), false)
  const role = read('.codex/agents/sdlc-prepare-explorer.toml')
  assert.ok(role.includes(`${home}/.agentic-sdlc/agents/sdlc-prepare-explorer.md`))
  assert.ok(read('.agents/skills/agentic-sdlc/SKILL.md').includes(`node "${home}/.agentic-sdlc/scripts/sdlc-state.mjs"`))
  assert.equal(install(options()).written, 0)
  assert.equal(diagnose(options()).ready, true)
}))

test('global hooks merge with and uninstall around the user\'s own entries', () => fixture(({ home, options, read }) => {
  userCursorHooks(home)
  install(options('--platforms', 'cursor'))
  const merged = JSON.parse(read('.cursor/hooks.json'))
  assert.equal(merged.hooks.beforeShellExecution.length, 2)
  assert.deepEqual(merged.hooks.beforeShellExecution[0], USER_HOOK)
  assert.equal(diagnose(options('--platforms', 'cursor')).ready, true)
  assert.equal(uninstall({ ...options('--platforms', 'cursor'), apply: true }).applied, true)
  assert.deepEqual(JSON.parse(read('.cursor/hooks.json')).hooks, { beforeShellExecution: [USER_HOOK] })
  assert.equal(existsSync(join(home, '.agentic-sdlc')), false)
}))

test('uninstalling one host keeps what the others still use', () => fixture(({ home, options }) => {
  install(options('--platforms', 'codex,copilot'))
  uninstall({ ...options('--platforms', 'copilot'), apply: true })
  assert.equal(existsSync(join(home, '.copilot')), false)
  assert.equal(diagnose(options('--platforms', 'codex')).ready, true)
}))

test('global upgrade rewrites our files and preserves the user\'s hooks', () => fixture(({ root, home, options, read }) => {
  const previous = join(root, 'previous')
  for (const name of ['agents', 'commands', 'phases', 'references', 'scripts', 'skills', 'templates', 'integrations']) {
    cpSync(join(ROOT, name), join(previous, name), { recursive: true })
  }
  appendFileSync(join(previous, 'commands/sdlc.md'), '\nold\n')
  userCursorHooks(home)
  install(options('--platforms', 'cursor'), previous)
  const result = upgrade({ ...options('--platforms', 'cursor'), fromSource: previous, apply: true })
  assert.equal(result.applied, true)
  assert.deepEqual(result.changes.map(c => c.path), ['.agentic-sdlc/commands/sdlc.md'])
  assert.equal(JSON.parse(read('.cursor/hooks.json')).hooks.beforeShellExecution.length, 2)
  assert.equal(diagnose(options('--platforms', 'cursor')).ready, true)
}))

test('global hooks gate publication only inside SDLC projects', () => fixture(({ root, home, options }) => {
  install(options('--platforms', 'codex'))
  const plain = join(root, 'plain')
  const project = join(root, 'project')
  mkdirSync(join(project, 'docs/requirements'), { recursive: true })
  mkdirSync(join(project, 'src'))
  mkdirSync(plain)
  writeFileSync(join(project, 'docs/requirements/sdlc-metadata.yml'), 'x: 1\n')
  const run = (cwd, tool_name, tool_input) => spawnSync(process.execPath,
    [join(home, '.agentic-sdlc/scripts/sdlc-hook-bridge.mjs'), 'codex', '--global'],
    { input: JSON.stringify({ cwd, tool_name, tool_input }), encoding: 'utf8' }).stdout
  const commit = { command: 'git commit -m x' }
  assert.equal(run(plain, 'Bash', commit), '')
  assert.match(run(join(project, 'src'), 'Bash', commit), /deny/)
  assert.match(run(plain, 'Write', { file_path: 'docs/requirements/sdlc-metadata.yml' }), /deny/)
}))
