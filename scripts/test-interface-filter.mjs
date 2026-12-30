import assert from 'node:assert/strict'
import test from 'node:test'
import {
  allInterfaceFilters,
  clearInterfaceFilters,
  filterInterfaces,
  interfaceAddressFilter,
  interfaceAddressFilters,
  interfaceFilterCounts,
  updateInterfaceFilters,
} from '../src/interfaceFilter.ts'

function nic(name, up, ipv4 = [], ipv6 = [], mac = null) {
  return Object.freeze({
    name, up, operState: up ? 'UP' : 'DOWN', mac,
    ipv4: Object.freeze(ipv4), ipv6: Object.freeze(ipv6),
  })
}

const rows = Object.freeze([
  nic('v4only', true, ['192.0.2.10/24'], [], '02:00:00:00:00:10'),
  nic('v6only', false, [], ['2001:db8::6/64']),
  nic('dual0', true, ['192.0.2.20/24'], ['2001:db8::20/64']),
  nic('idle0', false),
  nic('extra-v4', true, ['192.0.2.30/24', '192.0.2.31/24']),
])

const names = result => result.matches.map(row => row.name)

test('五种地址族选择以 ipv4 和 ipv6 源字段为准', () => {
  assert.deepEqual(Object.keys(interfaceAddressFilters), ['all', 'ipv4', 'ipv6', 'dual', 'none'])
  assert.equal(interfaceAddressFilter(rows[0]), 'ipv4')
  assert.equal(interfaceAddressFilter(rows[1]), 'ipv6')
  assert.equal(interfaceAddressFilter(rows[2]), 'dual')
  assert.equal(interfaceAddressFilter(rows[3]), 'none')
  assert.deepEqual(names(filterInterfaces(rows, '', 'all')), ['v4only', 'v6only', 'dual0', 'idle0', 'extra-v4'])
  assert.deepEqual(names(filterInterfaces(rows, '', 'ipv4')), ['v4only', 'dual0', 'extra-v4'])
  assert.deepEqual(names(filterInterfaces(rows, '', 'ipv6')), ['v6only', 'dual0'])
  assert.deepEqual(names(filterInterfaces(rows, '', 'dual')), ['dual0'])
  assert.deepEqual(names(filterInterfaces(rows, '', 'none')), ['idle0'])
})

test('关键词、仅 UP 和地址族取交集，搜索所有地址字段', () => {
  assert.deepEqual(names(filterInterfaces(rows, {
    query: '2001:DB8', onlyUp: true, address: 'ipv6',
  })), ['dual0'])
  assert.deepEqual(names(filterInterfaces(rows, {
    query: '02:00:00:00:00:10', onlyUp: true, address: 'ipv4',
  })), ['v4only'])
  assert.deepEqual(names(filterInterfaces(rows, {
    query: '192.0.2.3', onlyUp: false, address: 'dual',
  })), [])
  assert.deepEqual(names(filterInterfaces(rows, {
    query: 'extra', onlyUp: true, address: 'none',
  })), [])
  assert.deepEqual(names(filterInterfaces(rows, '  V4ONLY  ', 'all', true)), ['v4only'])
})

test('计数始终来自完整快照而不是当前查询或交集', () => {
  assert.deepEqual(interfaceFilterCounts(rows), {
    all: 5, up: 3, ipv4: 3, ipv6: 2, dual: 1, none: 1,
  })
  const result = filterInterfaces(rows, {query: 'missing', onlyUp: true, address: 'none'})
  assert.deepEqual(result.counts, {all:5, up:3, ipv4:3, ipv6:2, dual:1, none:1})
  assert.equal(result.matches.length, 0)
})

test('空数组、空筛选和清除单维或全部筛选保持纯函数边界', () => {
  assert.deepEqual(filterInterfaces([], allInterfaceFilters), {
    counts: {all:0, up:0, ipv4:0, ipv6:0, dual:0, none:0}, matches: [],
  })
  const active = {query:'missing', onlyUp:true, address:'dual'}
  assert.deepEqual(clearInterfaceFilters(active, 'query'), {query:'', onlyUp:true, address:'dual'})
  assert.deepEqual(clearInterfaceFilters(active, 'onlyUp'), {query:'missing', onlyUp:false, address:'dual'})
  assert.deepEqual(clearInterfaceFilters(active, 'address'), {query:'missing', onlyUp:true, address:'all'})
  assert.deepEqual(clearInterfaceFilters(active), {query:'', onlyUp:false, address:'all'})
  assert.deepEqual(updateInterfaceFilters(active, null), {query:'', onlyUp:false, address:'all'})
  assert.deepEqual(updateInterfaceFilters(active, {address:'ipv6'}), {query:'missing', onlyUp:true, address:'ipv6'})
})
