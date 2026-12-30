import type { ForwardRule, ForwardStatus } from './api'

export const loopbackHosts = ['127.0.0.1', '::1', 'localhost']
export const forwardNames = {local:'本地转发',dynamic:'动态转发',remote:'远程转发'}
export const listenPort = (rule:ForwardRule) => rule.type === 'remote' ? rule.remotePort : rule.localPort
export const endpoint = (host:string, port:number) => (host.includes(':') ? '[' + host + ']' : host) + ':' + port
export const listenAddr = (rule:ForwardRule) => endpoint(
  rule.type === 'remote' || rule.localHost === 'localhost' ? '127.0.0.1' : rule.localHost, listenPort(rule))
export const forwarding = (status?:ForwardStatus) => status?.phase === 'starting' || status?.phase === 'running'

function validHost(host:string) {
  if (host.length > 253) return false
  if (!host.includes(':')) return host.split('.').every(label=>
    /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,62}$/.test(label) && !label.endsWith('-'))
  if (!/^[0-9a-fA-F:.]+$/.test(host)) return false
  return URL.canParse('http://[' + host + ']/')
}

export function validateForward(rule:ForwardRule, rules:ForwardRule[]) {
  if (!rule.name.trim() || new TextEncoder().encode(rule.name).length > 128 ||
      /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(rule.name)) throw Error('规则名称不能为空，限单行 128 个 UTF-8 字节')
  if (!loopbackHosts.includes(rule.localHost)) throw Error(rule.type === 'remote'
    ? '本机目标仅允许回环地址 127.0.0.1、::1 或 localhost，禁止通过远程转发访问局域网其他主机'
    : '仅允许监听回环地址 127.0.0.1、::1 或 localhost，禁止对外监听')
  const ports = [rule.localPort]
  if (rule.type === 'local') ports.push(rule.targetPort)
  if (rule.type === 'remote') ports.push(rule.remotePort)
  if (!ports.every(n=>Number.isInteger(n) && n>=1 && n<=65535))
    throw Error('端口必须在 1–65535 之间')
  if (rule.type === 'local' && !validHost(rule.targetHost)) throw Error('请填写有效的目标主机名或 IP 地址')
  if (rule.type === 'remote') {
    if (rules.some(other=>other.id !== rule.id && other.type === 'remote' &&
        other.profileId === rule.profileId && other.remotePort === rule.remotePort))
      throw Error('此连接的服务器监听端口已被其他远程转发规则使用')
  } else if (rules.some(other=>other.id !== rule.id && other.type !== 'remote' && listenAddr(other) === listenAddr(rule)))
    throw Error('本地监听地址和端口已被其他转发规则使用')
}
