# 炼丹炉

一款给 Windows 用户和朋友用的跨多 Agent 个人能力复利桌面软件：由 DeepSeek Harness、WorkBuddy 等已有 Agent 通过配套 Skill 自动沉淀踩坑、模板与专属 Skill，支持能力包互传与 GitHub 持续更新。

## 用户

用户不懂编程。和用户沟通始终讲他能看到、能点到的变化；需要拍板时给出 2–3 个选项与后果，不抛代码、命令、文件名或 Git 细节。

## 常用命令

- 启动：`npm run dev`（用户双击 `启动.bat` 即可打开）
- 一键检查：`npm run verify`（`vitest run && npm run typecheck && npm run build`，每批结束必须通过；git 提交时自动执行）
- 安装依赖：`npm install`

## 先读哪里

- 现在做到哪、下一步做什么：`docs/PROGRESS.md`
- 产品蓝图、任务清单与验收：`docs/PLAN.md`
- 界面与风格参考：`prototype/index.html`（一次性原型，不要直接在上面写正式代码）

## 怎么协作

- 每批开发按 `vibe-build` 技能执行。若当前会话未加载该技能，按以下 6 步兜底：
  1. 读 `docs/PROGRESS.md` 与 `docs/PLAN.md` 当前任务；`git status` 有他人未存档改动先问用户。
  2. 先跑一键检查，红了先修好再做新功能。
  3. 一批只做一条任务，不顺手改别的；顺手发现的问题记入 `PROGRESS.md` 待办。
  4. 真正运行并验证效果；改了逻辑就补自动化测试。
  5. 先更新 `PLAN.md` 勾选框与 `PROGRESS.md`，再选择性 `git add`（不用 `git add -A`）并提交 `第N批：<人话>（T-xx）`。
  6. 用人话汇报卡回复：现在能用什么 / 2 分钟怎么检查 / 自动检查与自检实况 / 下一批建议。
- 改坏了、开局检查就红、同一问题修 2 次未好、用户要回滚 → 按 `vibe-rescue` 处理。
- 涉及登录、数据库、付费/AI 接口、上传文件，或准备上线发给别人用 → 先按 `vibe-ship` 检查。

## 这个项目的特殊规定

- 视觉严守 `prototype/index.html` 的「A · 瑞士素白精密桌面风」反 AI 味规范：纯白画布 `#FFFFFF`、浅灰边栏 `#F7F7F8`、碳黑 `#141518` 主操作、仅 4/6/8px 圆角、1px 极细线框；禁止米黄陶土/蓝紫渐变、套娃卡片与假 macOS 三圆点黑框。
- 数据只存本机开放目录（JSON + 可读 Markdown + 标准 `SKILL.md`），零付费大模型 API、零重原生 C++ 编译依赖；打包发朋友的能力包必须彻底剥离「仅自己看」私密备注，导入与骨架生成绝不覆盖已有文件。
- 配套 Skill 与多 Agent 同步优先兼容 DeepSeek Harness、WorkBuddy 及通用标准 `SKILL.md` 目录。
- 检查更新对接用户 GitHub Releases，必须预留可选国内加速下载入口（照顾无 VPN 朋友），网络失败静默降级不阻塞主功能。

## 绝对不要

- 未经用户明确要求，不要运行 `git push`、`git reset --hard`、`git push --force`、`git clean`、`git checkout .`，也不要用 `--no-verify` 绕过钩子。
- 不要删除测试、改弱断言或修改验收标准来让检查变绿。
- 不要把密钥、密码写进代码或前端包，统一放进 `.env`（已被 `.gitignore` 忽略）。
- 不要凭记忆引入第三方包或接口，先查官方文档或包注册表确认存在。
