import { describe, expect, it } from 'vitest'
import { decodeUnicodeEscapes } from '../../shared/engine/rules'
import { searchHitFromCode, secidForCode, secidForIndex, tencentSymbolForIndex } from './symbols'

describe('market symbol mapping', () => {
  it('maps stock secids by board', () => {
    expect(secidForCode('600519')).toBe('1.600519')
    expect(secidForCode('300750')).toBe('0.300750')
    expect(secidForCode('688981')).toBe('1.688981')
  })

  it('decodes literal \\uXXXX escapes in search names (002579 中京电子)', () => {
    // 腾讯 smartbox 有时会把名字以字面量转义形式返回，fetch 到的文本不会被 JS 自动解码。
    expect(searchHitFromCode('002579', '\\u4e2d\\u4eac\\u7535\\u5b50').name).toBe('中京电子')
    expect(searchHitFromCode('002579', '中京电子').name).toBe('中京电子')
    expect(decodeUnicodeEscapes('真视通')).toBe('真视通')
    expect(decodeUnicodeEscapes('')).toBe('')
  })

  it('maps index secids by exchange, not by stock prefix rules', () => {
    expect(secidForIndex('000002')).toBe('1.000002')
    expect(secidForIndex('000680')).toBe('1.000680')
    expect(secidForIndex('399107')).toBe('0.399107')
    expect(tencentSymbolForIndex('000002')).toBe('sh000002')
    expect(tencentSymbolForIndex('399102')).toBe('sz399102')
  })
})
