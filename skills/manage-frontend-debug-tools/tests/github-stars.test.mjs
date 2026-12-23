import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/github-stars.mjs', import.meta.url))
const stub = `import { writeSync } from 'node:fs'
globalThis.fetch = async url => {
  writeSync(3, url + '\\n')
  if (url.endsWith('/sample/missing')) return { ok: false, status: 404 }
  const repo = new URL(url).pathname.slice('/repos/'.length)
  const data = { full_name: repo, stargazers_count: repo === 'sample/ok' ? 42 : 0, html_url: 'https://github.com/' + repo }
  if (repo === 'sample/no-count') delete data.stargazers_count
  if (repo === 'sample/fraction') data.stargazers_count = 1.5
  if (repo === 'sample/negative') data.stargazers_count = -1
  if (repo === 'sample/no-name') delete data.full_name
  if (repo === 'sample/bad-url') data.html_url = 'not a URL'
  return { ok: true, json: async () => data }
}`

function run(expectedStatus, ...args) {
  const child = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(stub), script, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  })
  assert.ifError(child.error)
  assert.equal(child.status, expectedStatus)
  return { stdout: child.stdout, stderr: child.stderr, requests: child.output[3].split('\n').filter(Boolean) }
}

test('a zero-star success exits zero', () => {
  const { stdout, stderr, requests } = run(0, '--json', 'sample/zero')
  const { repositories, errors } = JSON.parse(stdout)
  assert.deepEqual(repositories, [{ repository: 'sample/zero', stars: 0, url: 'https://github.com/sample/zero' }])
  assert.deepEqual(errors, [])
  assert.deepEqual(requests, ['https://api.github.com/repos/sample/zero'])
  assert.equal(stderr, '')
})

test('unknown option values never enter diagnostics', () => {
  for (const [arg, diagnostic] of [
    ['--token=fixture-only', 'Unknown option: --token'],
    ['--token=user@fixture-only', 'Unknown option: --token'],
    ['--user@fixture-only=value', 'Unknown option'],
  ]) {
    const { stdout, stderr, requests } = run(1, '--json', 'sample/ok', arg)
    assert.equal(stdout, '')
    assert.equal(stderr.trimEnd(), diagnostic)
    assert.deepEqual(requests, [])
  }
})

test('mixed JSON batch keeps successes and identifies validation and API failures', () => {
  const { stdout, stderr, requests } = run(1, '--json', 'invalid', 'sample/ok', 'https://github.com/sample/missing.git')
  assert.deepEqual(requests.sort(), ['https://api.github.com/repos/sample/missing', 'https://api.github.com/repos/sample/ok'])
  const result = JSON.parse(stdout)
  assert.deepEqual(result.repositories, [{ repository: 'sample/ok', stars: 42, url: 'https://github.com/sample/ok' }])
  assert.deepEqual(result.errors, [
    { repository: 'invalid', error: 'Invalid repository: invalid' },
    { repository: 'sample/missing', error: 'GitHub API returned 404' },
  ])
  assert.equal(stderr, '')
})

test('simple spelling errors remain identifiable without requests', () => {
  const inputs = ['bad', 'also-bad']
  const { stdout, requests } = run(1, '--json', ...inputs)
  const { repositories, errors } = JSON.parse(stdout)
  assert.deepEqual(repositories, [])
  assert.deepEqual(errors, inputs.map(repository => ({ repository, error: 'Invalid repository: ' + repository })))
  assert.deepEqual(requests, [])
})

test('invalid paths never enter error labels or messages, and do not trigger requests', () => {
  const inputs = ['/home/fixture-user/work', ' C:/Users/fixture-user/work ', 'C:\\Users\\fixture-user\\work',
    '\\\\fixture-host\\fixture-user', '~/fixture-user', 'file:///home/fixture-user', 'relative/fixture-user/work',
    './repo', '../repo', 'sample/.', 'https://github.com/sample/..']
  const labels = inputs.map((_, i) => `input #${i + 1}`)
  for (const options of [[], ['--json']]) {
    const { stdout, stderr, requests } = run(1, ...options, ...inputs)
    assert.deepEqual(requests, [])
    assert.doesNotMatch(stdout + stderr, /fixture|sample|repo\//)
    if (options.length) {
      const { repositories, errors } = JSON.parse(stdout)
      assert.deepEqual(repositories, [])
      assert.deepEqual(errors.map(item => item.repository), labels)
      assert.equal(stderr, '')
    } else {
      assert.equal(stdout, '')
      for (const label of labels) assert.ok(stderr.includes(label + ':'))
    }
  }
})

test('invalid API fields are per-item errors and dotted names with zero stars succeed', () => {
  const invalid = ['sample/no-count', 'sample/fraction', 'sample/negative', 'sample/no-name', 'sample/bad-url']
  const valid = ['sample/.github', 'sample/example.js']
  const { stdout, stderr, requests } = run(1, '--json', ...invalid, ...valid)
  const { repositories, errors } = JSON.parse(stdout)
  assert.deepEqual(repositories, valid.map(repository => ({ repository, stars: 0, url: 'https://github.com/' + repository })))
  assert.deepEqual(errors.map(item => item.repository), invalid)
  for (const item of errors) assert.match(item.error, /Invalid GitHub API response/)
  assert.equal(requests.length, invalid.length + valid.length)
  assert.equal(stderr, '')
})

test('unknown option reports its spelling before any query or self-test', () => {
  for (const args of [['sample/ok', '--jsno'], ['--self-test', '--jsno']]) {
    const { stdout, stderr, requests } = run(1, ...args)
    assert.equal(stdout, '')
    assert.match(stderr, /Unknown option: --jsno/)
    assert.deepEqual(requests, [])
  }
})

test('mixed text batch writes the count to stdout and the failure to stderr', () => {
  const { stdout, stderr, requests } = run(1, 'sample/ok', 'bad')
  assert.match(stdout, /^sample\/ok\t42\thttps:\/\/github\.com\/sample\/ok\t\S+\n$/)
  assert.match(stderr, /Invalid repository: bad/)
  assert.deepEqual(requests, ['https://api.github.com/repos/sample/ok'])
})

test('no repository arguments prints usage without requests', () => {
  const { stdout, stderr, requests } = run(1, '--json')
  assert.equal(stdout, '')
  assert.match(stderr, /Usage: github-stars\.mjs/)
  assert.deepEqual(requests, [])
})

test('sensitive URLs are identified only by position in both output formats', () => {
  const inputs = ['https://fixture-user:fixture-secret@github.com/sample/repo',
    'https://github.com/sample/repo?token=fixture-secret']
  for (const options of [[], ['--json']]) {
    const { stdout, stderr, requests } = run(1, ...options, 'sample/ok', ...inputs)
    assert.doesNotMatch(stdout + stderr, /fixture-user|fixture-secret|sample\/repo/)
    const labels = ['input #2', 'input #3']
    if (options.length) {
      const result = JSON.parse(stdout)
      assert.equal(result.repositories[0].stars, 42)
      assert.deepEqual(result.errors.map(item => item.repository), labels)
      for (const item of result.errors) assert.match(item.error, /credentials|query/i)
    } else {
      for (const label of labels) assert.ok(stderr.includes(label))
    }
    assert.deepEqual(requests, ['https://api.github.com/repos/sample/ok'])
  }
})

test('self-test rejects repository arguments and JSON mode before execution', () => {
  for (const args of [['--json', '--self-test'], ['--self-test', 'sample/ok']]) {
    const { stdout, stderr, requests } = run(1, ...args)
    assert.equal(stdout, '')
    assert.match(stderr, /--self-test.*alone/)
    assert.deepEqual(requests, [])
  }
})
