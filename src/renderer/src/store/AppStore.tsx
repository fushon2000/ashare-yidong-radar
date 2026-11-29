import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import type {
  AppSettings,
  AuctionSnapshot,
  CountState,
  LimitEvent,
  LimitUpState,
  PersistedState,
  SearchHit,
  StockEntry,
  StockSnapshot,
  WindowDeviation
} from '../../../shared/types'
import { DEFAULT_SETTINGS, DEFAULT_STATE } from '../../../shared/types'
import {
  decodeUnicodeEscapes,
  normalizeCode,
  severeCountFor,
  thresholdSetFor
} from '../../../shared/engine/rules'
import {
  buildAlignedSeries,
  computeAllWindows,
  isSevereTriggered,
  severeUtilization
} from '../../../shared/engine/series'
import { countStateOf } from '../../../shared/engine/counting'
import { nextAuction, nextLimitUp } from '../../../shared/engine/intraday'
import { fmtTime } from '../../../shared/engine/format'

export type AppMode = 'live' | 'history'
export type ToastKind = 'info' | 'success' | 'error'

export interface ToastItem {
  id: number
  kind: ToastKind
  message: string
}

export interface StockView {
  snapshot: StockSnapshot | null
  loading: boolean
  error: string | null
  loadedAt: number
}

export interface SimulationState {
  todayPct: number | null
  indexPct: number | null
  futureGainPct: number
  locked: boolean
}

export interface StockMetric {
  windows: WindowDeviation[]
  utilization: number
  severe: boolean
  todayPct: number
  count: CountState
}

interface AppContextValue {
  ready: boolean
  stocks: StockEntry[]
  settings: AppSettings
  selectedCode: string | null
  views: Record<string, StockView>
  metrics: Record<string, StockMetric>
  /** 当日集合竞价快照（按代码），只在内存里 */
  auctions: Record<string, AuctionSnapshot>
  /** 当日涨停封单状态（按代码），只在内存里 */
  limitStates: Record<string, LimitUpState>
  simulation: SimulationState
  mode: AppMode
  historyDate: string | null
  toasts: ToastItem[]
  settingsOpen: boolean
  totalStocks: number
  selectedStock: StockEntry | null
  selectedView: StockView | null
  addStock(hit: SearchHit): void
  removeStock(code: string): void
  selectStock(code: string): void
  reorderStock(code: string, targetCode: string | null): void
  updateSettings(next: Partial<AppSettings>): void
  resetSettings(): void
  setSimulation(next: Partial<SimulationState>): void
  resetSimulation(): void
  setMode(mode: AppMode): void
  setHistoryDate(date: string | null): void
  openSettings(open: boolean): void
  toast(message: string, kind?: ToastKind): void
  removeToast(id: number): void
  refreshAll(silent?: boolean): Promise<void>
  loadSnapshot(code: string, options?: { demo?: boolean; forceRefresh?: boolean; settings?: AppSettings }): Promise<void>
  loadDemoWatchlist(): Promise<void>
  dismissAllToasts(): void
}

const AppContext = createContext<AppContextValue | null>(null)

function mergeSettings(input?: Partial<AppSettings>): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...(input ?? {}),
    thresholds: {
      ...DEFAULT_SETTINGS.thresholds,
      ...(input?.thresholds ?? {})
    }
  }
}

function normalizeState(state: PersistedState): PersistedState {
  const settings = mergeSettings(state.settings)
  const savedVersion = typeof state.version === 'number' ? state.version : 1
  if (savedVersion < 2 && settings.thresholds.st3 === 12) {
    // v1 的「主板 ST 3 日 12%」基于 2026-07-06 前的旧规（ST 涨跌幅 ±5%）。
    // 新《交易规则》将主板 ST 涨跌幅放宽到 ±10%，对应异常波动阈值同步为 20%。
    settings.thresholds = { ...settings.thresholds, st3: 20 }
  }
  // 旧数据可能含已删除的 groups / groupId：一律忽略，按 code 去重保留股票。
  const seen = new Set<string>()
  const stocks = (state.stocks ?? []).filter((stock) => {
    if (!stock || typeof stock.code !== 'string' || seen.has(stock.code)) return false
    seen.add(stock.code)
    return true
  }).map((stock, index) => ({
    code: stock.code,
    // 旧版本搜索存进去的 \uXXXX 转义名（如 002579）在这里修回中文，下次保存即写回。
    name: typeof stock.name === 'string' ? decodeUnicodeEscapes(stock.name) : stock.code,
    order: Number.isFinite(stock.order) ? stock.order : index,
    note: typeof stock.note === 'string' ? stock.note : undefined
  }))
  return {
    version: DEFAULT_STATE.version,
    stocks,
    selectedCode: state.selectedCode ?? null,
    settings
  }
}

export function AppProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [ready, setReady] = useState(false)
  const [stocks, setStocks] = useState<StockEntry[]>([])
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [selectedCode, setSelectedCode] = useState<string | null>(null)
  const [views, setViews] = useState<Record<string, StockView>>({})
  const [auctions, setAuctions] = useState<Record<string, AuctionSnapshot>>({})
  const [limitStates, setLimitStates] = useState<Record<string, LimitUpState>>({})
  const [simulation, setSimulationState] = useState<SimulationState>({
    todayPct: null,
    indexPct: null,
    futureGainPct: 0,
    locked: false
  })
  const [mode, setMode] = useState<AppMode>('live')
  const [historyDate, setHistoryDateState] = useState<string | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)

  const selectedRef = useRef<string | null>(null)
  const stocksRef = useRef<StockEntry[]>([])
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS)
  const viewsRef = useRef<Record<string, StockView>>({})
  const auctionsRef = useRef<Record<string, AuctionSnapshot>>({})
  const limitStatesRef = useRef<Record<string, LimitUpState>>({})
  const simRef = useRef<SimulationState>(simulation)
  const alertRef = useRef(new Map<string, { severe: boolean; lastNotified: number }>())
  const limitAlertRef = useRef(new Map<string, number>())
  const limitNotifiedRef = useRef(new Map<string, number>())
  const loadingRef = useRef(new Set<string>())
  const bootRef = useRef(false)
  const toastIdRef = useRef(0)

  useEffect(() => { selectedRef.current = selectedCode }, [selectedCode])
  useEffect(() => { stocksRef.current = stocks }, [stocks])
  useEffect(() => { settingsRef.current = settings }, [settings])
  useEffect(() => { viewsRef.current = views }, [views])
  useEffect(() => { auctionsRef.current = auctions }, [auctions])
  useEffect(() => { limitStatesRef.current = limitStates }, [limitStates])
  useEffect(() => { simRef.current = simulation }, [simulation])

  const toast = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = ++toastIdRef.current
    setToasts((current) => [...current, { id, kind, message }])
    setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id))
    }, 4200)
  }, [])

  const removeToast = useCallback((id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id))
  }, [])

  const loadSnapshot = useCallback(async (
    code: string,
    options?: { demo?: boolean; forceRefresh?: boolean; settings?: AppSettings }
  ): Promise<void> => {
    if (loadingRef.current.has(code)) return
    loadingRef.current.add(code)
    setViews((current) => ({
      ...current,
      [code]: {
        snapshot: current[code]?.snapshot ?? null,
        loading: true,
        error: null,
        loadedAt: current[code]?.loadedAt ?? 0
      }
    }))
    try {
      const snapshot = await window.api.market.getSnapshot({
        code,
        demo: options?.demo,
        forceRefresh: options?.forceRefresh,
        settings: options?.settings ?? settingsRef.current
      })
      setViews((current) => ({
        ...current,
        [code]: { snapshot, loading: false, error: null, loadedAt: Date.now() }
      }))
      // 直接输 6 位代码添加的股票，列表里存的名字就是代码本身；快照的
      // instrument.name 是行情返回的真名，顺手回填（保存 effect 会写回）。
      // 只有名字缺失或等于代码的行才回填，搜索加进来的真名不动。
      const realName = snapshot.instrument.name
      if (realName && realName !== code) {
        setStocks((current) => {
          const row = current.find((stock) => stock.code === code)
          if (!row || (row.name && row.name !== code)) return current
          return current.map((stock) => (stock.code === code ? { ...stock, name: realName } : stock))
        })
      }
      if (selectedRef.current === code && !simRef.current.locked) {
        setSimulationState((current) => ({
          ...current,
          todayPct: null,
          indexPct: null
        }))
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '加载行情失败'
      setViews((current) => ({
        ...current,
        [code]: {
          snapshot: current[code]?.snapshot ?? null,
          loading: false,
          error: message,
          loadedAt: current[code]?.loadedAt ?? 0
        }
      }))
    } finally {
      loadingRef.current.delete(code)
    }
  }, [])

  const loadAll = useCallback(async (force = false, sourceSettings?: AppSettings): Promise<void> => {
    const list = stocksRef.current
    for (let i = 0; i < list.length; i += 3) {
      const chunk = list.slice(i, i + 3)
      await Promise.all(chunk.map((stock) => {
        const view = viewsRef.current[stock.code]
        const old = !view?.snapshot || Date.now() - (view.loadedAt || 0) > 10 * 60 * 1000
        return (force || old) ? loadSnapshot(stock.code, { forceRefresh: force, settings: sourceSettings }) : Promise.resolve()
      }))
    }
  }, [loadSnapshot])

  const refreshAll = useCallback(async (silent = false): Promise<void> => {
    const list = stocksRef.current
    if (list.length === 0) return
    try {
      const quotes = await window.api.market.getQuotes(list.map((stock) => stock.code))
      setViews((current) => {
        const next = { ...current }
        for (const [code, quote] of Object.entries(quotes)) {
          const view = next[code]
          if (view?.snapshot) {
            next[code] = {
              ...view,
              snapshot: {
                ...view.snapshot,
                quote: { ...quote, tradeDate: undefined },
                stale: false,
                fetchedAt: Date.now()
              },
              loadedAt: Date.now()
            }
          }
        }
        return next
      })
      // 集合竞价与涨停封单：每次报价轮询推进一次（纯函数，见 intraday.ts）。
      // 报价里没有涨停价时（东财源），用昨收 × (1 + 涨跌幅限制）估算。
      const now = new Date()
      const nextAuctions: Record<string, AuctionSnapshot> = {}
      const nextLimits: Record<string, LimitUpState> = {}
      for (const [code, quote] of Object.entries(quotes)) {
        const auction = nextAuction(auctionsRef.current[code] ?? null, quote, now)
        if (auction) nextAuctions[code] = auction
        const instrument = viewsRef.current[code]?.snapshot?.instrument
        const limitUp = quote.limitUp ??
          (instrument ? Math.round(quote.prevClose * (1 + instrument.limitPct / 100) * 100) / 100 : null)
        const limit = nextLimitUp(limitStatesRef.current[code] ?? null, quote, limitUp, now)
        if (limit) nextLimits[code] = limit.state
      }
      if (Object.keys(nextAuctions).length > 0) {
        setAuctions((current) => ({ ...current, ...nextAuctions }))
      }
      if (Object.keys(nextLimits).length > 0) {
        setLimitStates((current) => ({ ...current, ...nextLimits }))
      }
    } catch (error) {
      if (!silent) {
        const message = error instanceof Error ? error.message : '刷新报价失败'
        toast(message, 'error')
      }
    }
    await loadAll(false)
  }, [loadAll, toast])

  // Initial state load.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const state = normalizeState(await window.api.state.load())
        if (cancelled) return
        setStocks(state.stocks)
        setSettings(state.settings)
        setSelectedCode(state.selectedCode ?? state.stocks[0]?.code ?? null)
        setReady(true)
      } catch (error) {
        if (!cancelled) {
          toast(error instanceof Error ? error.message : '读取本地设置失败', 'error')
          setReady(true)
        }
      }
    })()
    return () => { cancelled = true }
  }, [toast])

  // Load snapshots after boot and when new stocks appear.
  useEffect(() => {
    if (!ready) return
    if (!bootRef.current) {
      bootRef.current = true
      void loadAll(false)
    }
  }, [ready, loadAll])

  useEffect(() => {
    if (!ready) return
    if (stocks.length === 0) return
    for (const stock of stocks) {
      if (!viewsRef.current[stock.code]?.snapshot && !loadingRef.current.has(stock.code)) {
        void loadSnapshot(stock.code)
      }
    }
  }, [ready, stocks, loadSnapshot])

  // Save state (debounced), not on every quote tick.
  useEffect(() => {
    if (!ready) return
    const timer = setTimeout(() => {
      const state: PersistedState = {
        version: 1,
        stocks,
        selectedCode,
        settings
      }
      void window.api.state.save(state).catch(() => undefined)
    }, 350)
    return () => clearTimeout(timer)
  }, [ready, stocks, selectedCode, settings])

  // Quote polling.
  useEffect(() => {
    if (!ready) return
    const timer = setInterval(() => { void refreshAll(true) }, Math.max(3000, settings.refreshMs))
    return () => clearInterval(timer)
  }, [ready, refreshAll, settings.refreshMs])

  const metrics = useMemo(() => {
    const result: Record<string, StockMetric> = {}
    for (const stock of stocks) {
      const snapshot = views[stock.code]?.snapshot
      if (!snapshot) continue
      try {
        const thresholds = thresholdSetFor(
          snapshot.instrument.board,
          snapshot.instrument.isST,
          settings.thresholds
        )
        const series = buildAlignedSeries(
          snapshot.bars,
          snapshot.benchmarkBars,
          snapshot.quote,
          snapshot.benchmarkQuote
        )
        const windows = computeAllWindows(series, thresholds)
        const count = countStateOf(
          series,
          thresholds.ordinary3,
          severeCountFor(snapshot.instrument.board, settings.thresholds),
          settings.countMode
        )
        result[stock.code] = {
          windows,
          utilization: severeUtilization(windows),
          severe: isSevereTriggered(windows) || count.triggered,
          todayPct: snapshot.quote.changePct,
          count
        }
      } catch {
        // A malformed snapshot should not take down the watchlist.
      }
    }
    return result
  }, [stocks, views, settings.thresholds, settings.countMode])

  // Transition-based alerts: no startup spam, cooldown per stock.
  useEffect(() => {
    if (!settings.alertEnabled) return
    for (const stock of stocks) {
      const metric = metrics[stock.code]
      if (!metric) continue
      const previous = alertRef.current.get(stock.code)
      if (!previous) {
        alertRef.current.set(stock.code, {
          severe: metric.severe,
          lastNotified: metric.severe ? Date.now() : 0
        })
        continue
      }
      if (
        metric.severe &&
        !previous.severe &&
        Date.now() - previous.lastNotified >= settings.alertCooldownMs
      ) {
        const name = views[stock.code]?.snapshot?.instrument.name ?? stock.name
        const body = metric.count.triggered
          ? `10 日内已 ${metric.count.count} 次同向异动，达到 ${metric.count.required} 次标准；请核对行情与公告。`
          : '10 日 / 30 日累计偏离值已越过阈值，请核对行情与公告。'
        void window.api.notify.show({
          title: `${name} 触发严重异动`,
          body,
          code: stock.code
        })
        previous.lastNotified = Date.now()
      }
      previous.severe = metric.severe
    }
  }, [metrics, settings.alertEnabled, settings.alertCooldownMs, stocks, views])

  // 炸板 / 回封提醒：只在封板状态翻转时推；首次封板只在页面内显示，不推
  // （避免开盘批量封板刷屏）。提醒开关关闭期间的事件直接记为已读，重开不补推。
  useEffect(() => {
    for (const stock of stocks) {
      const state = limitStates[stock.code]
      if (!state) continue
      const notified = limitNotifiedRef.current.get(stock.code) ?? 0
      const fresh = state.events.slice(notified)
      limitNotifiedRef.current.set(stock.code, state.events.length)
      if (!settings.alertEnabled) continue
      for (const event of fresh) {
        if (event.type === 'sealed') continue
        if (Date.now() - (limitAlertRef.current.get(stock.code) ?? 0) < settings.alertCooldownMs) continue
        const name = views[stock.code]?.snapshot?.instrument.name ?? stock.name
        const time = fmtTime(event.at)
        void window.api.notify.show({
          title: event.type === 'broken' ? `${name} 炸板` : `${name} 回封涨停`,
          body: event.type === 'broken'
            ? `${time} 从涨停回落，现价 ¥${event.price.toFixed(2)}，请核对行情。`
            : `${time} 重新封住涨停，现价 ¥${event.price.toFixed(2)}。`,
          code: stock.code
        })
        limitAlertRef.current.set(stock.code, Date.now())
      }
    }
  }, [limitStates, settings.alertEnabled, settings.alertCooldownMs, stocks, views])

  const selectedStock = useMemo(
    () => stocks.find((stock) => stock.code === selectedCode) ?? null,
    [stocks, selectedCode]
  )
  const selectedView = selectedCode ? views[selectedCode] ?? null : null

  const addStock = useCallback((hit: SearchHit) => {
    const code = normalizeCode(hit.code)
    const existing = stocksRef.current.find((stock) => stock.code === code)
    if (existing) {
      setSelectedCode(code)
      setMode('live')
      setHistoryDateState(null)
      toast(`${hit.name} 已在列表中`, 'info')
      return
    }
    const maxOrder = Math.max(-1, ...stocksRef.current.map((stock) => stock.order))
    const entry: StockEntry = {
      code,
      // 搜索结果的名字可能仍含字面量 \uXXXX 转义，存之前先解码。
      name: decodeUnicodeEscapes(hit.name),
      order: maxOrder + 1
    }
    setStocks((current) => [...current, entry])
    setSelectedCode(code)
    setMode('live')
    setHistoryDateState(null)
    void loadSnapshot(code)
    toast(`已添加 ${hit.name}`, 'success')
  }, [loadSnapshot, toast])

  const removeStock = useCallback((code: string) => {
    const next = stocksRef.current.filter((stock) => stock.code !== code)
    setStocks(next)
    setViews((current) => {
      const copy = { ...current }
      delete copy[code]
      return copy
    })
    setAuctions((current) => {
      const copy = { ...current }
      delete copy[code]
      return copy
    })
    setLimitStates((current) => {
      const copy = { ...current }
      delete copy[code]
      return copy
    })
    if (selectedRef.current === code) {
      setSelectedCode(next[0]?.code ?? null)
      setMode('live')
      setHistoryDateState(null)
    }
    toast('已移除', 'info')
  }, [toast])

  const selectStock = useCallback((code: string) => {
    setSelectedCode(code)
    setMode('live')
    setHistoryDateState(null)
    const view = viewsRef.current[code]
    if (!view?.snapshot || Date.now() - (view.loadedAt || 0) > 10 * 60 * 1000) {
      void loadSnapshot(code)
    }
  }, [loadSnapshot])

  const reorderStock = useCallback((code: string, targetCode: string | null) => {
    setStocks((current) => {
      const moving = current.find((stock) => stock.code === code)
      if (!moving) return current
      const rest = current
        .filter((stock) => stock.code !== code)
        .sort((a, b) => a.order - b.order)
      const targetIndex = targetCode
        ? rest.findIndex((stock) => stock.code === targetCode)
        : rest.length
      const insertAt = targetIndex < 0 ? rest.length : targetIndex
      rest.splice(insertAt, 0, moving)
      const orderMap = new Map(rest.map((stock, index) => [stock.code, index]))
      return current.map((stock) =>
        orderMap.has(stock.code) ? { ...stock, order: orderMap.get(stock.code)! } : stock
      )
    })
  }, [])

  const updateSettings = useCallback((next: Partial<AppSettings>) => {
    const merged = mergeSettings({ ...settingsRef.current, ...next })
    setSettings(merged)
    const benchmarkChanged =
      merged.benchmarkMode !== settingsRef.current.benchmarkMode ||
      merged.starBenchmark !== settingsRef.current.starBenchmark ||
      merged.dataSource !== settingsRef.current.dataSource
    if (benchmarkChanged) {
      setViews({})
      void loadAll(true, merged)
    }
  }, [loadAll])

  const resetSettings = useCallback(() => {
    setSettings(DEFAULT_SETTINGS)
    setViews({})
    void loadAll(true, DEFAULT_SETTINGS)
  }, [loadAll])

  const setSimulation = useCallback((next: Partial<SimulationState>) => {
    setSimulationState((current) => ({ ...current, ...next }))
  }, [])

  const resetSimulation = useCallback(() => {
    setSimulationState((current) => ({
      ...current,
      todayPct: null,
      indexPct: null,
      locked: false,
      futureGainPct: 0
    }))
  }, [])

  const setModeSafe = useCallback((next: AppMode) => {
    setMode(next)
    if (next === 'live') {
      resetSimulation()
      setHistoryDateState(null)
    }
  }, [resetSimulation])

  const setHistoryDate = useCallback((date: string | null) => {
    setHistoryDateState(date)
    setMode(date ? 'history' : 'live')
  }, [])

  const loadDemoWatchlist = useCallback(async () => {
    const demoStocks: Array<{ code: string; name: string }> = [
      { code: '600519', name: '贵州茅台' },
      { code: '300750', name: '宁德时代' },
      { code: '688981', name: '中芯国际' }
    ]
    const existing = new Set(stocksRef.current.map((stock) => stock.code))
    const additions = demoStocks
      .filter((item) => !existing.has(item.code))
      .map((item, index) => ({
        code: item.code,
        name: item.name,
        order: stocksRef.current.length + index
      }))
    if (additions.length > 0) {
      setStocks((current) => [...current, ...additions])
    }
    setSelectedCode('600519')
    for (const item of demoStocks) {
      await loadSnapshot(item.code, { demo: true })
    }
    toast('已载入演示数据，仅用于体验界面', 'info')
  }, [loadSnapshot, toast])

  const value: AppContextValue = {
    ready,
    stocks,
    settings,
    selectedCode,
    views,
    metrics,
    auctions,
    limitStates,
    simulation,
    mode,
    historyDate,
    toasts,
    settingsOpen,
    totalStocks: stocks.length,
    selectedStock,
    selectedView,
    addStock,
    removeStock,
    selectStock,
    reorderStock,
    updateSettings,
    resetSettings,
    setSimulation,
    resetSimulation,
    setMode: setModeSafe,
    setHistoryDate,
    openSettings: setSettingsOpen,
    toast,
    removeToast,
    refreshAll,
    loadSnapshot,
    loadDemoWatchlist,
    dismissAllToasts: () => setToasts([])
  }

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext)
  if (!value) throw new Error('useApp must be used inside AppProvider')
  return value
}
