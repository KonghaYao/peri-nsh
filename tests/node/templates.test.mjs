import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readTemplates } from '../../bridge/templates.mjs'

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), 'peri-template-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('templates preserve paragraphs, file order, member order and optional delegation', async (t) => {
  const root = await folder(t)
  const text = '# 帮助中心\n\n面向用户。\n\n不公开内部信息。\n\n## 编辑\n\n审稿。\n\n## 主编 [首席]\n核对。\n发布。'
  await writeFile(join(root, 'b.md'), text)
  await writeFile(join(root, 'a.md'), '\ufeff' + text.replaceAll('\n', '\r\n'))
  await writeFile(join(root, 'README.md'), 'Guide')
  await writeFile(join(root, 'extra.txt'), text)
  await writeFile(join(root, '.hidden.md'), text)
  await mkdir(join(root, 'archive.md'))
  await writeFile(join(root, 'archive.md/old.md'), text)
  const expected = ['a', 'b'].map((id) => ({
    id, title: '帮助中心', instructions: '面向用户。\n\n不公开内部信息。',
    members: [{ name: '编辑', role: '审稿。' }, { name: '主编', role: '核对。\n发布。', lead: true }],
  }))
  assert.deepEqual(await readTemplates(root), { templates: expected })
  await writeFile(join(root, 'b.md'), text.replace('编辑', '作者'))
  assert.equal((await readTemplates(root)).templates[1].members[0].name, '作者')
})

test('invalid templates have local diagnostics without dropping valid siblings', async (t) => {
  const root = await folder(t)
  const intro = '# 研究\n研究目标\n'
  const good = intro + '## 研究员\n核对原文。'
  const invalid = [
    '', '# 研究\n## 研究员\n职责', intro, intro + '## 研究员', good + '\n## 研究员 [首席]\n职责',
    intro + '## 首席执行官\n职责', intro + '## [首席]\n职责', intro + '### 数据员\n职责',
    intro + '## ' + '长'.repeat(41) + '\n职责', good + '长'.repeat(501), 'x'.repeat(65537), Buffer.from([255]),
  ]
  for (const [i, data] of invalid.entries()) await writeFile(join(root, i + '.md'), data)
  await writeFile(join(root, 'ok.md'), good)
  const { templates, problems } = await readTemplates(root)
  assert.deepEqual(templates.map(({ id }) => id), ['ok'])
  assert.equal(problems.length, invalid.length)
  for (const [i] of invalid.entries()) assert.ok(problems.some((error) => error.startsWith(i + '.md · ')))
  assert.ok(problems.every((error) => !error.includes(root)))
})

test('template discovery ignores linked files and does not follow a linked or missing template root', async (t) => {
  const root = await folder(t)
  const templates = join(root, 'template')
  assert.deepEqual((await readTemplates(templates)).templates, [])
  await mkdir(templates)
  await writeFile(join(root, 'outside.md'), '# Outside\nText\n## Person\nRole')
  await symlink(join(root, 'outside.md'), join(templates, 'linked.md'), 'file')
  assert.deepEqual(await readTemplates(templates), { templates: [] })
  await symlink(root, join(root, 'alias'), 'dir')
  assert.deepEqual((await readTemplates(join(root, 'alias'))).templates, [])
})
