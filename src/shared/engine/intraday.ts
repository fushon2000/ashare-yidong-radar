import type { AuctionSnapshot, LimitEvent, LimitUpState, Quote } from '../types'

/** 上海时间：交易日、分钟数、星期几（Intl 换算，与运行机器时区无关）。 */
export interface ShanghaiClock {
  date: string
  minutes: number
  weekday: string
}

export function shanghaiClock(now: Date): ShanghaiClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now)
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? ''
  const hour = Number(get('hour') ?? '0')
  const minute = Number(get('minute') ?? '0')
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: hour * 60 + minute,
    weekday: get('weekday')
  }
}

const AUCTION_START = 9 * 60 + 15
const AUCTION_END = 9 * 60 + 25
const OPEN_MINUTES = 9 * 60 + 30

/**
 * 集合竞价快照推进（纯函数，每次报价轮询调用一次）。
 * - 9:15 前：还没有竞价，返回旧快照。
 * - 9:15–9:25：实时更新，final=false；9:15–9:20 可撤单，数字会晃，仅供参考。
 * - 9:25–9:30：定格为 final，不再改写。
 * - 9:30 后：沿用当日已定格的快照；页面 9:30 后才打开时，用开盘价推算（开盘价即竞价价），
 *   竞价量无法单独获取，记为 null。
 * - 跨交易日自动重置；周末沿用周五的快照。
 */
export function nextAuction(
  prev: AuctionSnapshot | null,
  quote: Quote,
  now: Date
): AuctionSnapshot | null {
  if (!(quote.price > 0) || !(quote.prevClose > 0)) return prev
  const clock = shanghaiClock(now)
  if (clock.weekday === 'Sat' || clock.weekday === 'Sun') return prev
  if (clock.minutes < AUCTION_START) return prev
  if (prev && prev.date === clock.date && prev.final) return prev
  if (clock.minutes < AUCTION_END) {
    return {
      code: quote.code,
      price: quote.price,
      changePct: quote.changePct,
      volume: quote.volume ?? null,
      volumeRatio: quote.volumeRatio ?? null,
      capturedAt: now.getTime(),
      date: clock.date,
      final: false
    }
  }
  if (clock.minutes < OPEN_MINUTES) {
    return {
      code: quote.code,
      price: quote.price,
      changePct: quote.changePct,
      volume: quote.volume ?? null,
      volumeRatio: quote.volumeRatio ?? null,
      capturedAt: now.getTime(),
      date: clock.date,
      final: true
    }
  }
  // 9:30 后：当日已定格的快照沿用；9:25 前抓的未定格快照（可撤单期）不可信，改用开盘价推算。
  if (prev && prev.date === clock.date && prev.final) return prev
  return {
    code: quote.code,
    price: quote.open,
    changePct: ((quote.open / quote.prevClose) - 1) * 100,
    volume: null,
    volumeRatio: null,
    capturedAt: now.getTime(),
    date: clock.date,
    final: true
  }
}

/** 竞价价离触发价的距离：needPct 为还需要再涨的百分比。 */
export function auctionTriggerGap(
  auctionPrice: number,
  triggerPrice: number | null
): { triggered: boolean; near: boolean; needPct: number | null } {
  if (triggerPrice == null || !(triggerPrice > 0) || !(auctionPrice > 0)) {
    return { triggered: false, near: false, needPct: null }
  }
  const needPct = ((triggerPrice - auctionPrice) / auctionPrice) * 100
  const triggered = auctionPrice >= triggerPrice
  return { triggered, near: !triggered && needPct <= 2, needPct }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 涨停封单状态推进（纯函数，每次报价轮询调用一次）。
 * - limitUp 为 null 时无法判断，返回 null（保持旧状态）。
 * - 跨交易日自动重置；封板/炸板/回封只在状态翻转时各记一条事件。
 * - 封单量取买一量，封单金额 = 买一量（手）× 100 × 现价 / 10000（万元）。
 */
export function nextLimitUp(
  prev: LimitUpState | null,
  quote: Quote,
  limitUp: number | null,
  now: Date
): { state: LimitUpState; freshEvents: LimitEvent[] } | null {
  if (limitUp == null || !(limitUp > 0) || !(quote.price > 0)) return null
  const clock = shanghaiClock(now)
  if (clock.weekday === 'Sat' || clock.weekday === 'Sun') {
    return prev ? { state: prev, freshEvents: [] } : null
  }
  const base = prev && prev.date === clock.date ? prev : null
  const atLimit = quote.price >= limitUp - 0.005
  const sealedVolume = atLimit ? (quote.bid1Volume ?? null) : null
  const sealedAmount = sealedVolume != null ? round2((sealedVolume * 100 * quote.price) / 10000) : null
  const freshEvents: LimitEvent[] = []
  if (!base?.atLimit && atLimit) {
    const resealed = (base?.events ?? []).some((event) => event.type === 'broken')
    freshEvents.push({
      type: resealed ? 'resealed' : 'sealed',
      at: now.getTime(),
      price: quote.price,
      bid1Volume: sealedVolume ?? undefined
    })
  } else if (base?.atLimit && !atLimit) {
    freshEvents.push({ type: 'broken', at: now.getTime(), price: quote.price })
  }
  const state: LimitUpState = {
    code: quote.code,
    atLimit,
    since: atLimit ? (base?.atLimit ? base.since : now.getTime()) : null,
    sealedVolume,
    sealedAmount,
    prevSealedVolume: base?.sealedVolume ?? null,
    events: [...(base?.events ?? []), ...freshEvents],
    date: clock.date
  }
  return { state, freshEvents }
}
