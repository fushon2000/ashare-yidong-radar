import type { AuctionSnapshot, OutlookCell } from '../../../shared/types'
import { auctionTriggerGap } from '../../../shared/engine/intraday'
import { fmtPct, fmtPrice, statusClass } from '../../../shared/engine/format'

interface Props {
  auction: AuctionSnapshot | null
  cell10: OutlookCell | null
  cell30: OutlookCell | null
}

function TriggerCell({ label, cell, auctionPrice }: {
  label: string
  cell: OutlookCell | null
  auctionPrice: number
}): React.JSX.Element {
  if (!cell || cell.targetPrice == null) {
    return (
      <div className="intraday-cell">
        <span className="intraday-label">{label}触发价</span>
        <span className="intraday-value">{cell?.triggered ? <span className="hit-label">已触发</span> : '--'}</span>
      </div>
    )
  }
  const gap = auctionTriggerGap(auctionPrice, cell.targetPrice)
  return (
    <div className="intraday-cell">
      <span className="intraday-label">{label}触发价</span>
      <span className="intraday-value">¥{fmtPrice(cell.targetPrice)}</span>
      <span className={`intraday-sub ${gap.triggered ? 'hit' : gap.near ? 'warn' : ''}`}>
        {gap.triggered ? '开盘价已触发' : gap.near ? `接近触发，还差 ${fmtPct(gap.needPct)}` : `还差 ${fmtPct(gap.needPct)}`}
      </span>
    </div>
  )
}

export function AuctionPanel({ auction, cell10, cell30 }: Props): React.JSX.Element | null {
  if (!auction) return null
  return (
    <section className="panel intraday-panel">
      <div className="panel-head compact">
        <div>
          <h2 className="section-title">集合竞价</h2>
          <p className="section-desc">
            {auction.date} · {auction.final ? '9:25 定格' : '竞价进行中'}；9:15–9:20 可撤单，数字会晃，仅供参考；触发价按指数不动测算。
          </p>
        </div>
      </div>
      <div className="intraday-grid">
        <div className="intraday-cell">
          <span className="intraday-label">竞价价</span>
          <span className={`intraday-value ${statusClass(auction.changePct)}`}>¥{fmtPrice(auction.price)}</span>
          <span className={`intraday-sub ${statusClass(auction.changePct)}`}>{fmtPct(auction.changePct)}</span>
        </div>
        <div className="intraday-cell">
          <span className="intraday-label">竞价量</span>
          <span className="intraday-value">
            {auction.volume != null ? `${auction.volume.toLocaleString('zh-CN')} 手` : '--'}
          </span>
          <span className="intraday-sub">{auction.volume == null ? '开盘后打开，无法单独获取' : ''}</span>
        </div>
        <div className="intraday-cell">
          <span className="intraday-label">量比</span>
          <span className="intraday-value">{auction.volumeRatio != null ? auction.volumeRatio.toFixed(2) : '--'}</span>
        </div>
        <TriggerCell label="10日" cell={cell10} auctionPrice={auction.price} />
        <TriggerCell label="30日" cell={cell30} auctionPrice={auction.price} />
      </div>
    </section>
  )
}
