import { describe, expect, it } from 'vitest'
import { parseTencentQuote } from './tencent'

// 腾讯 qt.gtimg.cn 实测串：002771 真视通 2026-11-27 收盘（16:14:21）。
// 下标按实测核对：[6] 成交量 [9]/[10] 买一价/量 [19]/[20] 卖一价/量
// [37] 成交额（万元） [38] 换手率 [44] 流通市值（亿元） [45] 总市值（亿元）
// [47] 涨停价（19.60×1.1=21.56） [48] 跌停价（19.60×0.9=17.64） [49] 量比 [51] 均价。
const SAMPLE_QUOTE =
  '51~真视通~002771~21.10~19.60~19.50~952506~521350~431156~21.10~28286~21.09~714~21.08~1594~21.07~588~21.06~2373~21.11~904~21.12~1949~21.13~8480~21.14~17189~21.15~7971~~20261127161421~1.50~7.65~21.10~18.91~21.10/952506/1903529649~952506~190353~52.74~-94.31~~21.10~18.91~11.17~38.10~44.26~7.78~21.56~17.64~1.01~-2938~19.98~-91.99~-69.58~~~1.28~190352.9649~898.6490~4259~'

describe('parseTencentQuote', () => {
  it('parses base fields and depth fields from a real quote string', () => {
    const quote = parseTencentQuote('sz002771', SAMPLE_QUOTE)
    expect(quote).not.toBeNull()
    expect(quote?.code).toBe('002771')
    expect(quote?.name).toBe('真视通')
    expect(quote?.price).toBeCloseTo(21.1, 2)
    expect(quote?.prevClose).toBeCloseTo(19.6, 2)
    expect(quote?.open).toBeCloseTo(19.5, 2)
    expect(quote?.high).toBeCloseTo(21.1, 2)
    expect(quote?.low).toBeCloseTo(18.91, 2)
    expect(quote?.change).toBeCloseTo(1.5, 2)
    expect(quote?.changePct).toBeCloseTo(7.65, 2)
    expect(quote?.volume).toBe(952506)
    expect(quote?.amount).toBe(190353)
    expect(quote?.bid1Price).toBeCloseTo(21.1, 2)
    expect(quote?.bid1Volume).toBe(28286)
    expect(quote?.ask1Price).toBeCloseTo(21.11, 2)
    expect(quote?.ask1Volume).toBe(904)
    expect(quote?.turnoverRate).toBeCloseTo(52.74, 2)
    expect(quote?.floatMarketCap).toBeCloseTo(38.1, 2)
    expect(quote?.totalMarketCap).toBeCloseTo(44.26, 2)
    expect(quote?.limitUp).toBeCloseTo(21.56, 2)
    expect(quote?.limitDown).toBeCloseTo(17.64, 2)
    expect(quote?.volumeRatio).toBeCloseTo(1.01, 2)
    expect(quote?.avgPrice).toBeCloseTo(19.98, 2)
  })

  it('returns null for a short or invalid quote string', () => {
    expect(parseTencentQuote('sz002771', '51~真视通~002771~21.10')).toBeNull()
    expect(parseTencentQuote('sz002771', '51~真视通~002771~0~0')).toBeNull()
  })

  it('parses base fields when the tail (limit prices, amount) is absent', () => {
    const short = SAMPLE_QUOTE.split('~').slice(0, 35).join('~')
    const quote = parseTencentQuote('sz002771', short)
    expect(quote?.price).toBeCloseTo(21.1, 2)
    // 前 35 个字段里的盘口（成交量、买一/卖一）仍在，35 号之后的才缺失。
    expect(quote?.volume).toBe(952506)
    expect(quote?.bid1Volume).toBe(28286)
    expect(quote?.amount).toBeUndefined()
    expect(quote?.limitUp).toBeUndefined()
    expect(quote?.volumeRatio).toBeUndefined()
  })
})
