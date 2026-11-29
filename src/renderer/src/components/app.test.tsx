// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppProvider } from '../store/AppStore'
import App from '../App'
import { makeDemoSnapshot } from '../../../shared/engine/demo'
import { DEFAULT_SETTINGS, DEFAULT_STATE } from '../../../shared/types'

vi.mock('echarts', () => ({
  init: () => ({
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn()
  })
}))

class ResizeObserverMock {
  observe(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  ;(globalThis as unknown as { ResizeObserver: typeof ResizeObserverMock }).ResizeObserver = ResizeObserverMock
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  const settings = { ...DEFAULT_SETTINGS, refreshMs: 60000 }
  const state = {
    ...DEFAULT_STATE,
    settings,
    stocks: []
  }
  const api = {
    market: {
      search: vi.fn(async () => []),
      getSnapshot: vi.fn(async (request: { code: string; demo?: boolean; settings?: typeof settings }) => {
        if (!request.demo) throw new Error('offline')
        const snapshot = makeDemoSnapshot(request.code, request.settings ?? settings)
        if (!snapshot) throw new Error('no demo')
        return snapshot
      }),
      getQuotes: vi.fn(async () => ({})),
      clearCache: vi.fn(async () => true)
    },
    state: {
      load: vi.fn(async () => state),
      save: vi.fn(async (next: typeof state) => next)
    },
    notify: {
      show: vi.fn(async () => true)
    },
    app: {
      quit: vi.fn(async () => undefined),
      onSelectStock: vi.fn(() => () => undefined),
      onRefresh: vi.fn(() => () => undefined)
    }
  }
  ;(window as unknown as { api: typeof api }).api = api
})

describe('app shell', () => {
  it('renders the empty state and loads demo data', async () => {
    render(
      <React.StrictMode>
        <AppProvider>
          <App />
        </AppProvider>
      </React.StrictMode>
    )

    expect(await screen.findByText('还没有关注股票')).toBeTruthy()
    const demoButtons = screen.getAllByText(/演示数据/)
    fireEvent.click(demoButtons[0])

    await waitFor(() => {
      expect(screen.getAllByText('贵州茅台').length).toBeGreaterThan(0)
    }, { timeout: 5000 })
    expect(screen.getAllByText('10 日偏离').length).toBeGreaterThan(0)
    expect(screen.getAllByText('当日 / 第二日 / 第三日 / 第四日 / 第五日 触发测算').length).toBeGreaterThan(0)
    expect(screen.getAllByText('10 日内同向异动').length).toBeGreaterThan(0)
    expect(screen.getByText('盘中拖动模拟')).toBeTruthy()
    // 偏离值下方补齐现价与触发价：三张卡片各一行，测算表头也写明现价
    expect(screen.getAllByText(/现价 ¥/).length).toBeGreaterThanOrEqual(3)
    expect(screen.getAllByText(/触发价 ¥/).length).toBeGreaterThan(0)
  })

  it('switches to simulation when the today slider moves', async () => {
    render(
      <React.StrictMode>
        <AppProvider>
          <App />
        </AppProvider>
      </React.StrictMode>
    )
    const demoButtons = await screen.findAllByText(/演示数据/)
    fireEvent.click(demoButtons[0])
    await screen.findAllByText('贵州茅台', undefined, { timeout: 5000 })
    const sliders = document.querySelectorAll<HTMLInputElement>('input[type="range"]')
    expect(sliders.length).toBeGreaterThan(0)
    fireEvent.change(sliders[0], { target: { value: '5' } })
    await waitFor(() => {
      expect(screen.getAllByText('模拟中').length).toBeGreaterThan(0)
    })
  })

  it('backfills the real name when a stock was added by code', async () => {
    // 直接输 6 位代码回车添加：搜索无结果时行名先存成代码本身，快照回来后应回填真名。
    // 注：本文件各用例的渲染容器会并存，用 within(container) 限定在本用例内查询。
    const testApi = window as unknown as {
      api: {
        market: { getSnapshot: (...args: unknown[]) => Promise<unknown> }
        state: { load: () => Promise<unknown>; save: (...args: unknown[]) => Promise<unknown> }
      }
    }
    testApi.api.market.getSnapshot = async (request: unknown) => {
      const { code } = request as { code: string }
      const snapshot = makeDemoSnapshot(code, DEFAULT_SETTINGS)
      if (!snapshot) throw new Error('no demo')
      return snapshot
    }
    const { container } = render(
      <React.StrictMode>
        <AppProvider>
          <App />
        </AppProvider>
      </React.StrictMode>
    )
    const view = within(container)
    expect(await view.findByText('还没有关注股票')).toBeTruthy()
    const input = view.getByPlaceholderText(/搜索代码/) as HTMLInputElement
    fireEvent.change(input, { target: { value: '600519' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => {
      expect(view.getAllByText('贵州茅台').length).toBeGreaterThan(0)
    }, { timeout: 5000 })
    // 保存时也应写回真名，而不是代码。
    const saveMock = vi.mocked(testApi.api.state.save)
    await waitFor(() => {
      const calls = saveMock.mock.calls as Array<[{ stocks?: Array<{ code: string; name: string }> }]>
      const last = calls.at(-1)?.[0]
      expect(last?.stocks?.find((s) => s.code === '600519')?.name).toBe('贵州茅台')
    }, { timeout: 5000 })
  })

  it('shows the limit-up panel when a quote seals at the limit price', async () => {
    // 演示快照加载后，用“刷新行情”走一轮报价合并：报价封在涨停价上，封单面板应出现。
    const testApi = window as unknown as {
      api: {
        market: {
          getSnapshot: (...args: unknown[]) => Promise<unknown>
          getQuotes: (...args: unknown[]) => Promise<unknown>
        }
        state: { load: () => Promise<unknown>; save: (...args: unknown[]) => Promise<unknown> }
      }
    }
    testApi.api.market.getSnapshot = async (request: unknown) => {
      const { code } = request as { code: string }
      const snapshot = makeDemoSnapshot(code, DEFAULT_SETTINGS)
      if (!snapshot) throw new Error('no demo')
      return snapshot
    }
    const demo = makeDemoSnapshot('600519', DEFAULT_SETTINGS)
    if (!demo) throw new Error('no demo snapshot')
    const limitUp = Math.round(demo.quote.prevClose * 1.1 * 100) / 100
    testApi.api.market.getQuotes = async () => ({
      '600519': {
        ...demo.quote,
        price: limitUp,
        change: limitUp - demo.quote.prevClose,
        changePct: 10,
        bid1Price: limitUp,
        bid1Volume: 50000,
        volume: 200000,
        limitUp,
        limitDown: Math.round(demo.quote.prevClose * 0.9 * 100) / 100,
        floatMarketCap: 27000,
        source: 'tencent',
        timestamp: Date.now()
      }
    })
    const { container } = render(
      <React.StrictMode>
        <AppProvider>
          <App />
        </AppProvider>
      </React.StrictMode>
    )
    const view = within(container)
    const demoButtons = await view.findAllByText(/演示数据/)
    fireEvent.click(demoButtons[0])
    await view.findAllByText('贵州茅台', undefined, { timeout: 5000 })
    fireEvent.click(view.getByLabelText('刷新行情'))
    await waitFor(() => {
      expect(view.getByText('涨停封单')).toBeTruthy()
      expect(view.getByText('封单量')).toBeTruthy()
    }, { timeout: 5000 })
    // 封单金额 = 50000 手 × 100 × 涨停价 / 10000 万元
    expect(view.getByText(/万元/)).toBeTruthy()
  })
})
