import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { defaultReposDir, gitStateFile, gitWorkspaceDir } from '../../bridge/git.mjs'
import {
  GIT_URL_MAX, gitRepoName, gitUrlProblem, normalizeGitUrl, sameGitUrl,
} from '../../shared/git-url.mjs'
import { cleanWorkspace, snapshotWorkspace } from '../../shared/workspace.mjs'

test('Git URL validation allows HTTPS, SSH and scp-like remotes and rejects unsafe forms', () => {
  const valid = [
    ['https://github.com/acme/demo', 'https://github.com/acme/demo'],
    ['https://GitHub.com/acme/demo.git/', 'https://github.com/acme/demo.git'],
    ['https://host:8443/group/sub/repo', 'https://host:8443/group/sub/repo'],
    ['ssh://git@GitLab.com/acme/demo.git', 'ssh://git@gitlab.com/acme/demo.git'],
    ['ssh://git@host:2222/acme/demo', 'ssh://git@host:2222/acme/demo'],
    ['git@github.com:acme/demo.git', 'git@github.com:acme/demo.git'],
    ['  git@github.com:acme/demo  ', 'git@github.com:acme/demo'],
  ]
  for (const [input, normalized] of valid) {
    assert.equal(gitUrlProblem(input), '', input)
    assert.equal(normalizeGitUrl(input), normalized)
    assert.notEqual(gitRepoName(input), '')
  }
  assert.equal(gitRepoName('https://github.com/acme/demo.git'), 'demo')
  assert.equal(gitRepoName('git@github.com:acme/demo.git'), 'demo')

  const invalid = [
    '',
    '   ',
    'file:///tmp/repo',
    'ext::sh -c x',
    'http://github.com/acme/demo',
    'https://user:token@github.com/acme/demo',
    'https://token@github.com/acme/demo',
    'https://github.com/acme/demo?x=1',
    'https://github.com/acme/demo#fragment',
    'https://github.com/acme/demo?',
    'https://github.com/acme/demo#',
    '-oops',
    'https://github.com/acme/demo\nnext',
    'https://github.com/acme/demo x',
    'git@github.com:../repo',
    'git@github.com:acme',
    'https://github.com/acme',
    'https://github.com/acme/..',
    'https://github.com/acme/%2e%2e',
    'https://github.com/acme/.git',
    'ssh://root@host/acme/demo',
    'ssh://host/acme/demo',
    'https://github.com/' + 'a'.repeat(GIT_URL_MAX),
    'https://github.com/acme/demo\\evil',
  ]
  for (const input of invalid) {
    assert.notEqual(gitUrlProblem(input), '', input)
    assert.equal(normalizeGitUrl(input), null, input)
    assert.equal(gitRepoName(input), '', input)
  }
  assert.equal(sameGitUrl('https://github.com/acme/demo.git', 'https://github.com/acme/demo'), true)
  assert.equal(sameGitUrl('git@github.com:acme/demo.git', 'git@github.com:acme/demo'), true)
  assert.equal(sameGitUrl('https://github.com/acme/demo', 'https://github.com/acme/other'), false)
  assert.equal(sameGitUrl('https://github.com/acme/demo', 'ssh://git@github.com/acme/demo'), false)
  assert.equal(sameGitUrl('ssh://git@github.com:22/acme/demo', 'ssh://git@github.com/acme/demo'), true)
  assert.equal(sameGitUrl('ssh://git@github.com:2222/acme/demo', 'ssh://git@github.com/acme/demo'), false)
  assert.equal(sameGitUrl('file:///tmp/repo', 'file:///tmp/repo'), false)
})

function validWorkspace(projects) {
  return {
    version: 2,
    projects: projects ?? [{ id: 'default', title: '我的项目', instructions: '' }],
    sources: [],
    drafts: {},
    project: projects?.[0]?.id ?? 'default',
    profile: '本地用户',
    sessions: {},
  }
}

test('workspace whitelist preserves optional git binding and rejects invalid structures', () => {
  const legacy = validWorkspace()
  assert.doesNotThrow(() => cleanWorkspace(legacy))
  assert.equal('git' in cleanWorkspace(legacy).projects[0], false)

  const withGit = validWorkspace([
    {
      id: 'p1',
      title: 'Git 项目',
      instructions: '说明',
      git: { url: 'https://GitHub.com/acme/demo.git/', extra: 'SECRET_GIT' },
      extra: 'SECRET_PROJECT',
    },
    { id: 'p2', title: '普通项目', instructions: '' },
  ])
  const cleaned = cleanWorkspace(withGit)
  assert.deepEqual(cleaned.projects, [
    { id: 'p1', title: 'Git 项目', instructions: '说明', git: { url: 'https://github.com/acme/demo.git' } },
    { id: 'p2', title: '普通项目', instructions: '' },
  ])
  const snapshot = JSON.parse(snapshotWorkspace(withGit))
  assert.deepEqual(snapshot.projects[0].git, { url: 'https://github.com/acme/demo.git' })
  assert.equal(JSON.stringify(snapshot).includes('SECRET'), false)

  const bad = [
    null,
    'https://github.com/acme/demo',
    {},
    { url: 42 },
    { url: '' },
    { url: 'file:///tmp/repo' },
    { url: 'https://user:token@github.com/acme/demo' },
    { url: 'https://github.com/acme/demo?x=1' },
  ]
  for (const git of bad) {
    assert.throws(
      () => cleanWorkspace(validWorkspace([{ id: 'p', title: 'P', instructions: '', git }])),
      /本地工作区记录无法识别/,
      JSON.stringify(git),
    )
  }
})

test('default repos directory follows XDG_DATA_HOME and otherwise the home directory', () => {
  const xdg = join('/tmp', 'xdg-data')
  assert.equal(defaultReposDir({ XDG_DATA_HOME: xdg }, '/home/user'), join(xdg, 'peri-nsh', 'repos'))
  assert.equal(
    defaultReposDir({ XDG_DATA_HOME: 'relative' }, '/home/user'),
    join('/home/user', '.local/share/peri-nsh/repos'),
  )
  assert.equal(defaultReposDir({}, '/home/user'), join('/home/user', '.local/share/peri-nsh/repos'))
  assert.equal(
    defaultReposDir({ XDG_DATA_HOME: xdg, HOME: '/other' }),
    join(xdg, 'peri-nsh', 'repos'),
  )
  assert.equal(defaultReposDir({ HOME: '/other' }), join('/other', '.local/share/peri-nsh/repos'))

  const cwd = '/tmp/peri test/cwd'
  const hash = createHash('sha256').update(cwd).digest('hex')
  assert.equal(gitWorkspaceDir('/repos', cwd), join('/repos', hash))
  assert.equal(gitStateFile('/repos', cwd), join('/repos', hash, 'git-state.json'))
})
