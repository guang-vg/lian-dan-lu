import { describe, expect, it } from 'vitest'
import { createStarterEntries } from './seed'
import {
  collectUnfilledVars,
  renderTemplateText,
  resolveTemplateFileName,
  suggestBodyFileName,
  suggestSaveFileName,
  validateTemplateVars
} from './template'

describe('renderTemplateText', () => {
  it('replaces filled variables and keeps placeholders for unfilled or unknown ones', () => {
    const vars = [
      { key: '项目名', value: '发票自动整理' },
      { key: '作者', value: '' },
      { key: '空', value: '   ' }
    ]
    expect(renderTemplateText('【{{项目名}}】by {{作者}} in {{空}} / {{未知}}', vars)).toBe(
      '【发票自动整理】by {{作者}} in {{空}} / {{未知}}'
    )
  })

  it('replaces every occurrence and never expands text typed into a value', () => {
    const vars = [
      { key: 'a', value: '{{b}}' },
      { key: 'b', value: 'B' }
    ]
    expect(renderTemplateText('{{a}}-{{a}}-{{b}}', vars)).toBe('{{b}}-{{b}}-B')
  })

  it('returns the source unchanged when there are no variables', () => {
    expect(renderTemplateText('{{x}}', [])).toBe('{{x}}')
    expect(renderTemplateText('{{x}}', undefined)).toBe('{{x}}')
    expect(renderTemplateText('', [{ key: 'x', value: '1' }])).toBe('')
  })

  it('renders the starter template exactly as the preview shows it', () => {
    const [template] = createStarterEntries()
    const rendered = renderTemplateText(template.files?.[0].content ?? '', template.vars)
    expect(rendered).toContain('OUT = BASE / "output"')
    expect(rendered).toContain('【发票自动整理】运行完成 · 维护人：阿林')
    expect(rendered).not.toContain('{{')
  })
})

describe('validateTemplateVars', () => {
  it('trims keys and normalizes line endings', () => {
    const result = validateTemplateVars([{ key: ' 项目名 ', value: 'a\r\nb' }])
    expect(result).toEqual({ ok: true, vars: [{ key: '项目名', value: 'a\nb' }] })
  })

  it('accepts an empty list', () => {
    expect(validateTemplateVars([])).toEqual({ ok: true, vars: [] })
  })

  it('rejects malformed, duplicated or oversized variables with a user-facing message', () => {
    expect(validateTemplateVars('x')).toEqual({ ok: false, error: '填空变量格式无效' })
    expect(validateTemplateVars([null])).toEqual({ ok: false, error: '填空变量格式无效' })
    expect(validateTemplateVars([{ key: 1, value: 'x' }])).toEqual({ ok: false, error: '填空变量格式无效' })
    expect(validateTemplateVars([{ key: ' ', value: 'x' }])).toEqual({ ok: false, error: '填空变量名不能为空' })
    expect(validateTemplateVars([{ key: 'a{b', value: 'x' }])).toEqual({
      ok: false,
      error: '填空变量名不能包含花括号或换行'
    })
    expect(validateTemplateVars([{ key: 'a', value: 'x' }, { key: 'a', value: 'y' }])).toEqual({
      ok: false,
      error: '填空变量「a」重复'
    })
    expect(validateTemplateVars([{ key: 'a', value: 'x'.repeat(501) }])).toEqual({
      ok: false,
      error: '「a」的填写内容请控制在 500 字以内'
    })
    expect(validateTemplateVars(new Array(41).fill({ key: 'a', value: 'x' }))).toEqual({
      ok: false,
      error: '填空变量最多 40 个'
    })
  })
})

describe('collectUnfilledVars', () => {
  it('lists only unfilled variables that are actually used, in variable order', () => {
    const vars = [
      { key: '作者', value: '' },
      { key: '项目名', value: '已填' },
      { key: '输出目录', value: '  ' },
      { key: '没用到的', value: '' }
    ]
    expect(collectUnfilledVars(['{{项目名}} {{输出目录}}', 'by {{作者}}'], vars)).toEqual(['作者', '输出目录'])
    expect(collectUnfilledVars(['{{项目名}}'], vars)).toEqual([])
    expect(collectUnfilledVars(['{{作者}}'], [])).toEqual([])
  })
})

describe('resolveTemplateFileName', () => {
  it('accepts plain names and relative subfolders', () => {
    expect(resolveTemplateFileName('main.py')).toEqual({ ok: true, segments: ['main.py'], name: 'main.py' })
    expect(resolveTemplateFileName(' 启动.bat ')).toEqual({ ok: true, segments: ['启动.bat'], name: '启动.bat' })
    expect(resolveTemplateFileName('src\\app\\index.ts')).toEqual({
      ok: true,
      segments: ['src', 'app', 'index.ts'],
      name: 'src/app/index.ts'
    })
  })

  it('rejects anything that could escape the chosen directory or break Windows', () => {
    const rejected = [
      '',
      '   ',
      '../evil.txt',
      'a/../../evil.txt',
      './main.py',
      '/etc/passwd',
      '\\server\\share\\x.txt',
      'C:\\Windows\\x.txt',
      'a//b.txt',
      'dir/',
      'bad?.txt',
      'bad:name.txt',
      'name.',
      'a /b.txt',
      'con.txt',
      'NUL',
      'a'.repeat(101)
    ]
    for (const name of rejected) {
      expect(resolveTemplateFileName(name).ok, name).toBe(false)
    }
    expect(resolveTemplateFileName(null)).toEqual({ ok: false, reason: '文件名为空' })
    expect(resolveTemplateFileName('../evil.txt')).toEqual({
      ok: false,
      reason: '文件名不能包含上级目录（..）'
    })
  })
})

describe('suggested save file names', () => {
  it('builds a Windows-safe Markdown name from the title', () => {
    expect(suggestBodyFileName('新技术 10 分钟速通学习卡')).toBe('新技术 10 分钟速通学习卡.md')
    expect(suggestBodyFileName('A/B:C*D?')).toBe('A-B-C-D-.md')
    expect(suggestBodyFileName('  ...  ')).toBe('未命名经验.md')
  })

  it('uses the active template file name for multi-file entries', () => {
    const [template, pitfall] = createStarterEntries()
    expect(suggestSaveFileName(template, 1)).toBe('启动.bat')
    expect(suggestSaveFileName(template)).toBe('main.py')
    expect(suggestSaveFileName(pitfall)).toBe('Windows 中文路径与工作目录避坑法则.md')
  })
})
