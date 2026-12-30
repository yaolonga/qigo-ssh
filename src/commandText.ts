const encoder = new TextEncoder()
export const utf8Length = (text:string) => encoder.encode(text).length
export const unsafeLine = (text:string) => /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(text)

export const commandLimit = 4096
export function broadcastError(command:string) {
  if (unsafeLine(command)) return '广播命令不能包含换行、控制字符或双向文本控制符'
  if (!command.trim()) return '广播命令不能为空'
  if (utf8Length(command)>commandLimit) return '广播命令不能超过 4096 个 UTF-8 字节'
}
