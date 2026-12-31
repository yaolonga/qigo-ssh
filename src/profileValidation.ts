import type { Profile } from './api'

export type ProfileIssue = {
  field:'name'|'host'|'port'|'username'|'group'|'tags'
  message:string
}

const encoder = new TextEncoder()
const utf8Length = (text:string) => encoder.encode(text).length

function textIssue(value:string) {
  if (/\p{Cs}/u.test(value)) return '包含不完整的 Unicode 字符，请重新输入'
  if (/\p{Bidi_Control}/u.test(value)) return '请移除双向文本控制符'
  if (/[\p{Cc}\u2028\u2029]/u.test(value)) return '不能包含换行或控制字符'
}

function requiredIssue(value:string, label:string, limit:number) {
  if (!value) return '请填写'+label
  const issue = textIssue(value)
  if (issue) return issue
  if (utf8Length(value) > limit) return label+'不能超过 '+limit+' 个 UTF-8 字节'
}

function hostIssue(host:string) {
  if (/[\s/@]/.test(host)) return '主机地址不能包含空白字符、/ 或 @'
  const issue = requiredIssue(host,'主机地址',253)
  if (issue) return issue
  // Match ops_core::validate_host_port without rewriting the saved address.
  if (host.includes(':')) {
    const invalid = '请填写有效的 IPv6 地址，不加方括号或端口'
    if (/[^a-fA-F0-9:.]/.test(host)) return invalid
    try { new URL('http://['+host+']/') } catch { return invalid }
  } else if (host.split('.').some(label=>
    !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,62}$/.test(label) || label.endsWith('-'))) {
    return '主机名每段限 1–63 个英文字母、数字、下划线或连字符，首尾不能用连字符'
  }
}

export function validateProfile(p:Profile, tagText:string) {
  const issues:ProfileIssue[] = []
  const name = p.name.trim()
  const host = p.host.trim()
  const username = p.username.trim()
  const nameMessage = requiredIssue(name,'连接名称',128)
  if (nameMessage) issues.push({field:'name',message:nameMessage})
  const hostMessage = hostIssue(host)
  if (hostMessage) issues.push({field:'host',message:hostMessage})
  if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535)
    issues.push({field:'port',message:'端口须为 1–65535 的整数'})
  const userMessage = requiredIssue(username,'用户名',128)
  if (userMessage) issues.push({field:'username',message:userMessage})
  else if (/\p{White_Space}/u.test(username)) issues.push({field:'username',message:'用户名不能包含空白字符'})

  // Check each raw field separately. Joining them can turn two lone surrogates into a valid pair.
  const rawGroup = p.group ?? ''
  const groupMessage = textIssue(rawGroup)
  const group = rawGroup.trim()
  if (groupMessage) issues.push({field:'group',message:groupMessage})
  else if (utf8Length(group) > 64)
    issues.push({field:'group',message:'分组名称不能超过 64 个 UTF-8 字节'})

  // Empty and repeated entries count towards the limit before trimming and deduplication.
  const fields = tagText.split(/[,，]/,17)
  const tagMessage = fields.length > 16 ? '每条连接最多 16 个标签' : textIssue(tagText)
  if (tagMessage) {
    issues.push({field:'tags',message:tagMessage})
    return {issues,profile:null}
  }
  const tags = [...new Set(fields.map(tag=>tag.trim()).filter(Boolean))]
  if (tags.some(tag=>utf8Length(tag) > 32))
    issues.push({field:'tags',message:'单个标签不能超过 32 个 UTF-8 字节'})

  return {issues,profile:issues.length ? null : {...p,name,host,username,group,tags}}
}
