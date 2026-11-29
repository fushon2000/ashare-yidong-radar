import { describe, expect, it } from 'vitest'
import type { Quote } from '../types'
import { auctionTriggerGap, nextAuction, nextLimitUp } from './intraday'

function quote(overrides: Partial<Quote> = {}): Quote {
  return {
    code: '002771',
    name: '真视通',
    price: 20.5,
    prevClose: 19.6,
    open: 19.5,
    high: 20.6,
    low: 19.4,
    change: 0.9,
    changePct: 4.59,
    timestamp: Date.now(),
    source: 'tencent',
    volume: 120000,
    volumeRatio: 1.8,
    bid1Volume: 5000,
    limitUp: 21.56,
    limitDown: 17.64,
    ...overrides
  }
}

// 2026-11-30 是周一（交易日）；时间用 +08:00 写死，Intl 按上海时区换算。
const at = (time: string): Date => new Date(`2026-11-30T${time}:00+08:00`)

describe('nextAuction', () => {
  it('returns null before the auction starts', () => {
    expect(nextAuction(null, quote(), at('09:00'))).toBeNull()
  })

  it('tracks the live auction from 9:15 to 9:25 without finalizing', () => {
    const snapshot = nextAuction(null, quote(), at('09:20'))
    expect(snapshot?.final).toBe(false)
    expect(snapshot?.price).toBeCloseTo(20.5, 2)
    expect(snapshot?.changePct).toBeCloseTo(4.59, 2)
    expect(snapshot?.volume).toBe(120000)
    expect(snapshot?.date).toBe('2026-11-30')
  })

  it('freezes the snapshot at 9:25 and keeps it frozen after the open', () => {
    const live = nextAuction(null, quote(), at('09:20'))
    const frozen = nextAuction(live, quote({ price: 20.8, volume: 200000 }), at('09:26'))
    expect(frozen?.final).toBe(true)
    expect(frozen?.price).toBeCloseTo(20.8, 2)
    expect(frozen?.volume).toBe(200000)
    const afterOpen = nextAuction(frozen, quote({ price: 21.3, volume: 900000 }), at('09:35'))
    expect(afterOpen).toBe(frozen)
  })

  it('derives the auction price from the open when the page opens after 9:30', () => {
    const snapshot = nextAuction(null, quote({ open: 20.2, volume: 800000 }), at('09:35'))
    expect(snapshot?.final).toBe(true)
    expect(snapshot?.price).toBeCloseTo(20.2, 2)
    expect(snapshot?.changePct).toBeCloseTo(((20.2 / 19.6) - 1) * 100, 2)
    // 开盘后无法单独拿到竞价量，记为 null 而不是拿全天量冒充。
    expect(snapshot?.volume).toBeNull()
  })

  it('re-derives from the open when the stored snapshot never finalized', () => {
    const live = nextAuction(null, quote(), at('09:20'))
    expect(live?.final).toBe(false)
    const snapshot = nextAuction(live, quote({ open: 20.2 }), at('09:35'))
    expect(snapshot?.final).toBe(true)
    expect(snapshot?.price).toBeCloseTo(20.2, 2)
  })

  it('resets on the next trading day and leaves weekends untouched', () => {
    const friday = nextAuction(null, quote(), at('09:26'))
    const saturday = new Date('2026-12-05T10:00:00+08:00')
    expect(nextAuction(friday, quote(), saturday)).toBe(friday)
    const monday = nextAuction(friday, quote(), new Date('2026-12-07T09:20:00+08:00'))
    expect(monday?.date).toBe('2026-12-07')
    expect(monday?.final).toBe(false)
  })
})

describe('auctionTriggerGap', () => {
  it('flags triggered, near and far cases', () => {
    expect(auctionTriggerGap(21.14, 21.14)).toMatchObject({ triggered: true, near: false })
    expect(auctionTriggerGap(21.1, 21.14)).toMatchObject({ triggered: false, near: true })
    expect(auctionTriggerGap(21.1, 21.14).needPct).toBeCloseTo(0.19, 2)
    expect(auctionTriggerGap(19.6, 21.14)).toMatchObject({ triggered: false, near: false })
    expect(auctionTriggerGap(21.1, null)).toMatchObject({ triggered: false, near: false, needPct: null })
  })
})

describe('nextLimitUp', () => {
  it('returns null when the limit price is unknown', () => {
    expect(nextLimitUp(null, quote(), null, at('10:00'))).toBeNull()
  })

  it('records a seal with size and amount, then a break and a reseal', () => {
    const sealed = nextLimitUp(null, quote({ price: 21.56, bid1Volume: 28286 }), 21.56, at('10:00'))
    expect(sealed?.state.atLimit).toBe(true)
    expect(sealed?.state.sealedVolume).toBe(28286)
    // 封单金额 = 28286 手 × 100 × 21.56 / 10000 = 6098.46 万元
    expect(sealed?.state.sealedAmount).toBeCloseTo(6098.46, 2)
    expect(sealed?.freshEvents).toHaveLength(1)
    expect(sealed?.freshEvents[0].type).toBe('sealed')

    // 仍在封板、封单变小：不产生新事件，但记下上一轮封单量以便算趋势。
    const shrinking = nextLimitUp(sealed?.state ?? null, quote({ price: 21.56, bid1Volume: 20000 }), 21.56, at('10:05'))
    expect(shrinking?.freshEvents).toHaveLength(0)
    expect(shrinking?.state.prevSealedVolume).toBe(28286)
    expect(shrinking?.state.sealedVolume).toBe(20000)

    const broken = nextLimitUp(shrinking?.state ?? null, quote({ price: 21.0 }), 21.56, at('10:10'))
    expect(broken?.state.atLimit).toBe(false)
    expect(broken?.state.sealedVolume).toBeNull()
    expect(broken?.freshEvents[0].type).toBe('broken')
    expect(broken?.state.events).toHaveLength(2)

    const resealed = nextLimitUp(broken?.state ?? null, quote({ price: 21.56, bid1Volume: 15000 }), 21.56, at('10:20'))
    expect(resealed?.freshEvents[0].type).toBe('resealed')
    expect(resealed?.state.events).toHaveLength(3)
  })

  it('resets events on a new trading day', () => {
    const day1 = nextLimitUp(null, quote({ price: 21.56, bid1Volume: 1000 }), 21.56, at('10:00'))
    const day2 = nextLimitUp(day1?.state ?? null, quote({ price: 21.56, bid1Volume: 1000 }), 21.56, new Date('2026-12-01T10:00:00+08:00'))
    expect(day2?.state.events).toHaveLength(1)
    expect(day2?.state.events[0].type).toBe('sealed')
    expect(day2?.state.date).toBe('2026-12-01')
  })
})
