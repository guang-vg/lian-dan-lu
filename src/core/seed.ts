import type { VaultEntry } from './types'

/** Build the 3 starter demo entries created on first launch of an empty vault. */
export function createStarterEntries(): VaultEntry[] {
  return [
    {
      id: 'lib-1',
      kind: 'template',
      topic: 'Windows 发给朋友',
      version: 'v3',
      hits: 9,
      updated: '12-10',
      outdated: false,
      title: 'Python 自动化脚本起手模板',
      summary: '新建脚本直接铺好目录、UTF-8 编码防乱码与带暂停的双击启动文件。',
      privateNote: '已清掉旧版内网代理地址，打包发给朋友时此备注仍会自动隐藏。',
      history: [
        {
          ver: 'v3',
          date: '12-10',
          note: '加入自动填空位，累计复用 9 次',
          del: '- OUT = BASE / "output"',
          add: '+ OUT = BASE / "{{输出目录}}"  # 套用时自动替换'
        },
        {
          ver: 'v2',
          date: '11-04',
          note: 'DeepSeek Harness 补充强制 UTF-8 读写',
          del: '- open("config.json")',
          add: '+ Path("config.json").read_text(encoding="utf-8")'
        },
        {
          ver: 'v1',
          date: '10-12',
          note: '初次踩坑：发给同事双击黑窗闪退',
          del: '- python main.py',
          add: '+ chcp 65001 >nul && cd /d "%~dp0" && python main.py && pause'
        }
      ],
      vars: [
        { key: '项目名', value: '发票自动整理' },
        { key: '作者', value: '阿林' },
        { key: '输出目录', value: 'output' }
      ],
      files: [
        {
          name: 'main.py',
          content:
            'from pathlib import Path\n\n# 永远按脚本自身目录定位，避免双击时路径跑偏\nBASE = Path(__file__).resolve().parent\nOUT = BASE / "{{输出目录}}"\nOUT.mkdir(exist_ok=True)\n\ndef run():\n    print("【{{项目名}}】运行完成 · 维护人：{{作者}}")\n\nif __name__ == "__main__":\n    run()'
        },
        {
          name: '启动.bat',
          content: '@echo off\nchcp 65001 >nul\ncd /d "%~dp0"\npython main.py\necho.\npause'
        },
        {
          name: 'README.md',
          content:
            '# {{项目名}}\n\n- 维护人：{{作者}}\n- 输出目录：`./{{输出目录}}`\n\n直接双击 `启动.bat` 即可运行。'
        }
      ]
    },
    {
      id: 'lib-2',
      kind: 'pitfall',
      topic: 'Windows 发给朋友',
      version: 'v2',
      hits: 8,
      updated: '11-20',
      outdated: false,
      title: 'Windows 中文路径与工作目录避坑法则',
      summary: '禁止假设命令行当前路径，所有读写均基于程序本体目录并显式声明 UTF-8。',
      privateNote: '',
      history: [
        {
          ver: 'v2',
          date: '11-20',
          note: 'DeepSeek Harness 复用 8 次后固化为全局规则',
          del: '- 仅对 Python 脚本提醒',
          add: '+ 覆盖所有发给朋友双击运行的 Windows 工具'
        },
        {
          ver: 'v1',
          date: '10-12',
          note: '从桌面快捷方式打开时报错找不到配置',
          del: '- open("cfg.json")',
          add: '+ Path(__file__).resolve().parent / "cfg.json"'
        }
      ],
      body: '【触发场景】编写要发给朋友双击运行的 Windows 工具或自动化脚本。\n\n1. 所有路径一律基于程序本体目录拼接，禁止依赖当前工作目录；\n2. 文本读写显式声明 UTF-8，避免 Windows 默认 GBK 乱码；\n3. 批处理入口固定包含 chcp 65001 与 cd /d "%~dp0"。'
    },
    {
      id: 'lib-3',
      kind: 'doc',
      topic: '学习复盘',
      version: 'v2',
      hits: 5,
      updated: '12-02',
      outdated: false,
      title: '新技术 10 分钟速通学习卡',
      summary: '学习新工具只沉淀三件事：解决什么问题、最小可跑通案例、3 个高频新手坑。',
      privateNote: '',
      history: [
        {
          ver: 'v2',
          date: '12-02',
          note: '加入高频踩坑区块，WorkBuddy 复用 5 次',
          del: '- 仅记录功能清单',
          add: '+ 增加「3 个最易踩的新手坑」必填项'
        }
      ],
      vars: [
        { key: '学习主题', value: 'DeepSeek Harness 自定义 Skill' },
        { key: '日期', value: '2026-12-13' }
      ],
      body: '# 《{{学习主题}}》速通卡（{{日期}}）\n\n## 1. 一句话说清它解决什么问题\n（去掉术语，讲给朋友 10 秒听懂）\n\n## 2. 最小可跑通案例\n（只留 5 分钟能亲手跑通的核心步骤）\n\n## 3. 新手最容易踩的 3 个坑\n1. \n2. \n3. '
    }
  ]
}
