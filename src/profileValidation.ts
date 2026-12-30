import type { Profile } from './api'

export type ProfileIssue = {
  field:'name'|'host'|'port'|'username'|'group'|'tags'
  message:string
}

const encoder = new TextEncoder()
const control = /[\p{Cc}\p{Cs}\u2028\u2029]/u
const controlMessage = '分组和标签不能包含换行或控制字符'

export function validateProfile(p:Profile, tagText:string) {
  const issues:ProfileIssue[] = []
  const name = p.name.trim()
  const host = p.host.trim()
  const username = p.username.trim()
  if (!name) issues.push({field:'name',message:'请填写连接名称'})
  if (!host) issues.push({field:'host',message:'请填写主机地址'})
  else if (/[\s/@]/.test(host)) issues.push({field:'host',message:'主机地址不能包含空白字符、/ 或 @'})
  if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535)
    issues.push({field:'port',message:'端口须为 1–65535 的整数'})
  if (!username) issues.push({field:'username',message:'请填写用户名'})

  const rawGroup = p.group ?? ''
  const group = rawGroup.trim()
  // Keep the original check on the joined, untrimmed text before locating the affected fields.
  const hasControl = control.test(rawGroup + tagText)
  if (hasControl && control.test(rawGroup)) issues.push({field:'group',message:controlMessage})
  else if (encoder.encode(group).length > 64)
    issues.push({field:'group',message:'分组名称不能超过 64 个 UTF-8 字节'})

  // Empty and repeated entries count towards the limit before trimming and deduplication.
  const fields = tagText.split(/[,，]/,17)
  if (fields.length > 16) {
    issues.push({field:'tags',message:'每条连接最多 16 个标签'})
    return {issues,profile:null}
  }
  const tags = [...new Set(fields.map(tag=>tag.trim()).filter(Boolean))]
  if (hasControl && control.test(tagText)) issues.push({field:'tags',message:controlMessage})
  else if (tags.some(tag=>encoder.encode(tag).length > 32))
    issues.push({field:'tags',message:'单个标签不能超过 32 个 UTF-8 字节'})

  return {issues,profile:issues.length ? null : {...p,name,host,username,group,tags}}
}
