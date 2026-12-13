import { isSafePlainFileName } from './fileNames'

const MAX_LISTED_FILES = 200

/** Queue file names come from the user's own files, so any plain Windows file name is fine. */
export function isSafeQueueFileName(name: unknown): name is string {
  return isSafePlainFileName(name)
}

/**
 * The instruction copied to the clipboard so an Agent can turn the queued documents into
 * inbox drafts without the user writing any prompt. It only points at the two open folders.
 */
export function buildDigestPrompt(
  queueDir: string,
  inboxDir: string,
  fileNames: string[]
): string {
  const names = fileNames.slice(0, MAX_LISTED_FILES)
  const list = names.map((name, idx) => `${idx + 1}. ${name}`).join('\n')
  const more =
    fileNames.length > names.length ? `\n… 另有 ${fileNames.length - names.length} 份，请直接看目录` : ''

  return [
    '请把下面这些零散资料拆成以后能复用的经验，并投递到「炼丹炉」的 AI 收件箱。',
    '',
    '【待消化资料】都在这个文件夹里（它们只是副本，可以放心读）：',
    queueDir,
    list + more,
    '',
    '【怎么投递】每条经验写成一个 JSON 文件，放进收件箱文件夹：',
    inboxDir,
    '文件名用「日期-短标题.json」（例如 20261213-双击闪退修复.json），不要覆盖已有文件。',
    '',
    '每个 JSON 的字段：',
    '{',
    '  "title": "一句话标题",',
    '  "kind": "pitfall（踩坑法则）/ template（代码或骨架模板）/ doc（文档或学习模板）",',
    '  "topic": "专题名；相近的经验用同一个专题",',
    '  "summary": "一句话摘要",',
    '  "body": "以后能直接照做或直接复用的内容；代码、命令、关键步骤保留原文",',
    '  "agent": "你的名字"',
    '}',
    '',
    '【要求】',
    '1. 一条经验只讲一件事；一份资料里有几条，就拆成几个文件。',
    '2. 只沉淀以后还用得上的做法；一次性的流水账、闲聊和重复内容不要。',
    '3. 不要读取或改动经验库里其他文件夹的任何文件。',
    '4. 每成功投递完一份资料，就把它从待消化文件夹里删掉（原件在别处还有）。',
    '5. 全部做完后，告诉我一共投递了几条草稿、分别叫什么标题。'
  ].join('\n')
}
