import axios from 'axios'

// ローソク足情報の型
// [開始時刻(UNIX秒),始値,高値,安値,終値,出来高]
export type OHLC = [number, number, number, number, number, number]

// bitFlyerの約定履歴(必要な項目のみ)
export interface Execution {
  id: number
  price: number
  size: number
  exec_date: string
}

const API_URL = 'https://api.bitflyer.com/v1/getexecutions'

// 1リクエストで取得できる最大件数
const PAGE_SIZE = 500

// 続けて取得する時の間隔(APIの制限は5分間に500回)
const PAGE_INTERVAL = 200

// exec_dateはタイムゾーン表記の無いUTC
function toSeconds(execution: Execution): number {
  return Date.parse(execution.exec_date + 'Z') / 1000
}

/**
 * 約定履歴(古い順)からローソク足を作る
 * 最後の要素は、まだ確定していない現在の足
 * 約定が無かった足は、直前の終値で埋める
 */
export function buildCandles(executions: Execution[], period: number, count: number, now: number): OHLC[] {
  const start = (Math.floor(now / period) - count + 1) * period
  const candles: OHLC[] = []
  let lastPrice: number | undefined
  let i = 0

  // 最初の足より前の約定は、直前の終値としてだけ使う
  while(i < executions.length && toSeconds(executions[i]) < start) {
    lastPrice = executions[i].price
    i++
  }

  for(let n = 0; n < count; n++) {
    const time = start + n * period
    let candle: OHLC | undefined

    while(i < executions.length && toSeconds(executions[i]) < time + period) {
      const { price, size } = executions[i]
      if(candle === undefined) {
        candle = [time, price, price, price, price, size]
      } else {
        candle[2] = Math.max(candle[2], price)
        candle[3] = Math.min(candle[3], price)
        candle[4] = price
        candle[5] += size
      }
      i++
    }

    if(candle === undefined) {
      if(lastPrice === undefined) {
        throw new Error('ローソク足を作るための約定履歴が足りません')
      }
      candle = [time, lastPrice, lastPrice, lastPrice, lastPrice, 0]
    }

    lastPrice = candle[4]
    candles.push(candle)
  }

  return candles
}

/**
 * ローソク足を取得する関数を作る
 * 初回は必要な期間をさかのぼって取得し、2回目以降は新しい約定だけを取得する
 * period 1本の秒数, count 本数(現在の足を含む)
 */
export function createCandleFetcher(symbol: string, period: number, count: number): () => Promise<OHLC[]> {
  // 取得済みの約定履歴(古い順)
  let executions: Execution[] = []

  return async () => {
    const start = (Math.floor(Date.now() / 1000 / period) - count + 1) * period
    const lastId = executions.length > 0 ? executions[executions.length - 1].id : 0

    // 新しい順に取得していく
    let fetched: Execution[] = []
    while(true) {
      const params: { [key: string]: string | number } = { product_code: symbol, count: PAGE_SIZE }
      if(fetched.length > 0) {
        params.before = fetched[fetched.length - 1].id
      }
      const response = await axios.get<Execution[]>(API_URL, { params, timeout: 10 * 1000 })
      const page = response.data
      fetched = fetched.concat(page.filter((item) => item.id > lastId))

      // 取得済みの約定か、必要な期間より前まで届いたら終わり
      if(page.length === 0) break
      const oldest = page[page.length - 1]
      if(oldest.id <= lastId || toSeconds(oldest) < start) break

      await new Promise<void>((resolve) => setTimeout(() => resolve(), PAGE_INTERVAL))
    }

    // 途中で失敗した場合に歯抜けにならないよう、全て取得できてから反映する
    const merged = executions.concat(fetched.reverse())

    // 古い約定を捨てる(直前の終値として使う1件は残す)
    let first = 0
    while(first + 1 < merged.length && toSeconds(merged[first + 1]) < start) {
      first++
    }
    executions = merged.slice(first)

    return buildCandles(executions, period, count, Date.now() / 1000)
  }
}
