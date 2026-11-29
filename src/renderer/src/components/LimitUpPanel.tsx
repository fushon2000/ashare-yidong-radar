import type { LimitEvent, LimitUpState, Quote } from '../../../shared/types'
import { fmtPrice, fmtTime } from '../../../shared/engine/format'

interface Props {
  limitState: LimitUpState | null
  quote: Quote
  limitUp: number | null
}

const EVENT_LABEL: Record<LimitEvent['type'], string> = {
  sealed: '封板',
  broken: '炸板',
  resealed: '回封'
}

export function LimitUpPanel({ limitState, quote, limitUp }: Props): React.JSX.Element | null {
  const hasDepth = quote.bid1Volume != null || quote.limitUp != null
  const nearLimit = limitUp != null && quote.price >= limitUp * 0.98 && quote.price < limitUp
  const show = limitState?.atLimit === true || (limitState?.events.length ?? 0) > 0 || nearLimit
  if (!show) return null

  const sealed = limitState?.atLimit === true
  const sealedVolume = limitState?.sealedVolume ?? null
  const prevSealedVolume = limitState?.prevSealedVolume ?? null
  const trend = sealed && sealedVolume != null && prevSealedVolume != null
    ? sealedVolume - prevSealedVolume
    : null
  // 封单占比：优先用封单金额 / 流通市值，否则用封单量 / 当日成交量。
  const sealedShare = sealed && limitState?.sealedAmount != null
    ? quote.floatMarketCap != null && quote.floatMarketCap > 0
      ? { value: (limitState.sealedAmount / (quote.floatMarketCap * 10000)) * 100, label: '占流通市值' }
      : quote.volume != null && quote.volume > 0 && sealedVolume != null
        ? { value: (sealedVolume / quote.volume) * 100, label: '占今日成交量' }
        : null
    : null
  const sealedMinutes = sealed && limitState?.since != null
    ? Math.max(0, Math.round((Date.now() - limitState.since) / 60000))
    : null

  return (
    <section className="panel intraday-panel">
      <div className="panel-head compact">
        <div>
          <h2 className="section-title">涨停封单</h2>
          <p className="section-desc">
            {sealed
              ? `封板中${sealedMinutes != null ? ` · 已封 ${sealedMinutes} 分钟` : ''} · 涨停价 ¥${fmtPrice(limitUp)}`
              : nearLimit
                ? `临近涨停 · 涨停价 ¥${fmtPrice(limitUp)}`
                : '今日有过炸板 / 回封'}
            {hasDepth ? '' : ' · 当前报价源无盘口数据，封单量不可见（设置里把报价源切到腾讯后可用）。'}
          </p>
        </div>
      </div>
      {sealed && hasDepth && (
        <div className="intraday-grid">
          <div className="intraday-cell">
            <span className="intraday-label">封单量</span>
            <span className="intraday-value">{sealedVolume != null ? `${sealedVolume.toLocaleString('zh-CN')} 手` : '--'}</span>
          </div>
          <div className="intraday-cell">
            <span className="intraday-label">封单金额</span>
            <span className="intraday-value">{limitState?.sealedAmount != null ? `${limitState.sealedAmount.toLocaleString('zh-CN')} 万元` : '--'}</span>
          </div>
          <div className="intraday-cell">
            <span className="intraday-label">封单趋势</span>
            <span className="intraday-value">
              {trend == null ? '--' : trend === 0 ? '持平' : `${trend > 0 ? '+' : ''}${trend.toLocaleString('zh-CN')} 手`}
            </span>
            <span className="intraday-sub">相对上一轮询</span>
          </div>
          <div className="intraday-cell">
            <span className="intraday-label">{sealedShare?.label ?? '封单占比'}</span>
            <span className="intraday-value">{sealedShare ? `${sealedShare.value.toFixed(2)}%` : '--'}</span>
          </div>
        </div>
      )}
      {(limitState?.events.length ?? 0) > 0 && (
        <div className="event-list">
          {limitState?.events.map((event, index) => (
            <div className="event-row" key={`${event.at}-${index}`}>
              <span className={`event-tag ${event.type}`}>{EVENT_LABEL[event.type]}</span>
              <span className="event-time">{fmtTime(event.at)}</span>
              <span className="event-price">¥{fmtPrice(event.price)}</span>
              {event.bid1Volume != null && <span className="event-note">买一 {event.bid1Volume.toLocaleString('zh-CN')} 手</span>}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
