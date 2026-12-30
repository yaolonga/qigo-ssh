import type { SnippetDraft } from './api'

import { commandLimit, unsafeLine, utf8Length } from './commandText'

// Keep in sync with ops-ssh/store/snippets.rs. Reject instead of sanitizing shell input.
export function snippetError({ name, command, description }: Omit<SnippetDraft,'id'>) {
  if (!name.trim() || !command.trim()) return '片段名称和命令不能为空'
  if (utf8Length(name) > 128 || utf8Length(command) > commandLimit || utf8Length(description) > 1024) {
    return '名称、命令、说明分别限 128、4096、1024 个 UTF-8 字节'
  }
  if ([name,command,description].some(unsafeLine)) {
    return '片段不能包含换行、控制字符或双向文本控制符'
  }
}

export const examples = [
  { icon:'disk', name:'磁盘空间', command:'df -h', description:'查看各文件系统的容量和使用率' },
  { icon:'memory', name:'内存用量', command:'free -m', description:'按 MiB 查看内存和交换空间' },
  { icon:'pulse', name:'系统负载', command:'uptime', description:'查看运行时长和平均负载' },
  { icon:'globe', name:'监听端口', command:'ss -lntu', description:'查看 TCP 和 UDP 监听端口' },
] as const
