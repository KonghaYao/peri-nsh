import { constants, lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MEMBER_NAME_MAX, MEMBER_ROLE_MAX } from '../shared/workspace.mjs'

// Templates ship alongside the bridge. Never discover instructions in a
// connected project's cwd or accept a directory from an HTTP request.
const bundled = fileURLToPath(new URL('../template', import.meta.url))
const maxBytes = 64 * 1024
const leadTag = '[首席]'

class TemplateProblem extends Error {}

function parseTemplate(id, source) {
  const sections = []
  for (const line of source.trim().split(/\r?\n/)) {
    if (/^#+(?:\s|$)/.test(line)) {
      const prefix = sections.length ? '## ' : '# '
      if (!line.startsWith(prefix) || !line.slice(prefix.length).trim()) {
        throw new TemplateProblem('请用一级标题写模板名，用二级标题写成员名称')
      }
      sections.push({ heading: line.slice(prefix.length).trim(), lines: [] })
    } else if (!sections.length) {
      throw new TemplateProblem('第一行应为模板标题')
    } else {
      sections.at(-1).lines.push(line)
    }
  }
  const [intro, ...definitions] = sections
  const instructions = intro.lines.join('\n').trim()
  if (!instructions) throw new TemplateProblem('缺少项目说明')
  if (!definitions.length) throw new TemplateProblem('至少需要一名成员')
  const names = new Set()
  const members = definitions.map(({ heading, lines }) => {
    const lead = heading.endsWith(leadTag)
    const name = lead ? heading.slice(0, -leadTag.length).trim() : heading
    const role = lines.join('\n').trim()
    if (!name || name.length > MEMBER_NAME_MAX || /[\x00-\x1f\x7f]/.test(name)) {
      throw new TemplateProblem('成员名称应为 1 到 ' + MEMBER_NAME_MAX + ' 个字符的单行文字')
    }
    if (name === '首席执行官' || names.has(name)) throw new TemplateProblem('「' + name + '」名称已占用')
    if (!role || role.length > MEMBER_ROLE_MAX) {
      throw new TemplateProblem('「' + name + '」职责应为 1 到 ' + MEMBER_ROLE_MAX + ' 个字符')
    }
    names.add(name)
    return { name, role, ...(lead && { lead: true }) }
  })
  return { id, title: intro.heading, instructions, members }
}

async function readTemplate(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw new TemplateProblem('请选择 64 KiB 以内的普通文件')
    const bytes = await file.readFile()
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new TemplateProblem('请使用 UTF-8 编码')
    }
  } finally {
    await file.close()
  }
}

export async function readTemplates(directory = bundled) {
  const templates = []
  const problems = []
  let entries
  try {
    if (!(await lstat(directory)).isDirectory()) return { templates, problems: ['模板目录不可用'] }
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return { templates, problems: ['无法读取模板目录'] }
  }
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.md') &&
    !entry.name.startsWith('.') && entry.name.toLowerCase() !== 'readme.md')
  for (const name of files.map((file) => file.name).sort()) {
    try {
      const source = await readTemplate(join(directory, name))
      templates.push(parseTemplate(name.slice(0, -3), source))
    } catch (error) {
      problems.push(name + ' · ' + (error instanceof TemplateProblem ? error.message : '无法读取文件'))
    }
  }
  return { templates, ...(problems.length && { problems }) }
}
