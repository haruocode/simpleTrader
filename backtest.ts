import axios from 'axios'
import fs from 'fs'
import path from 'path'

/**
 * index.tsの売買ロジックを過去データで検証する
 *
 * npm run backtest -- --days 90 --cost 2
 *   --days 検証する日数
 *   --cost 片道のコスト(bps, 1bps = 0.01%)。スプレッドの半分 + スリッページ + 手数料
 *
 * 価格はbitFlyerのチャート用データ(非公式API)の1分足を使う
 */

// [開始時刻(UNIX秒), 始値, 終値]
export type Bar = [number, number, number]

export interface Trade {
  side: 'BUY' | 'SELL'
  openTime: number
  closeTime: number
  gross: number // コスト抜きの損益(円)
  cost: number // 往復のコスト(円)
}

const SYMBOL = 'FX_BTC_JPY'
const PERIOD = 20
const VOLUME = 0.01
const CHUNK = 12 * 60 * 60 // 1リクエストで取得できる期間(秒)
const CONCURRENCY = 4
const CACHE_DIR = path.join(process.cwd(), 'cache')

/**
 * 1分足をまとめる。約定が無かった足は直前の終値で埋める
 */
export function aggregate(minutes: Bar[], seconds: number): Bar[] {
  const bars: Bar[] = []
  for(const [time, open, close] of minutes) {
    const start = Math.floor(time / seconds) * seconds
    let last = bars[bars.length - 1]
    while(last && last[0] + seconds < start) {
      last = [last[0] + seconds, last[2], last[2]]
      bars.push(last)
    }
    if(last && last[0] === start) {
      last[2] = close
    } else {
      bars.push([start, open, close])
    }
  }
  return bars
}

/**
 * 足が確定するたびに終値とSMAを比べ、次の足の始値で売買する
 * 最後のポジションは、最後の足の終値で決済する
 */
export function simulate(bars: Bar[], period: number, volume: number, costBps: number): Trade[] {
  const trades: Trade[] = []
  const rate = costBps / 10000
  let side: 'BUY' | 'SELL' | 'NONE' = 'NONE'
  let entryPrice = 0
  let entryTime = 0
  let sum = 0

  const close = (price: number, time: number) => {
    if(side === 'NONE') return
    const diff = side === 'BUY' ? price - entryPrice : entryPrice - price
    trades.push({ side, openTime: entryTime, closeTime: time, gross: diff * volume, cost: (entryPrice + price) * volume * rate })
  }

  for(let i = 0; i < bars.length - 1; i++) {
    sum += bars[i][2]
    if(i >= period) sum -= bars[i - period][2]
    if(i < period - 1) continue

    const average = sum / period
    const price = bars[i][2]
    const next: 'BUY' | 'SELL' | 'NONE' = price > average ? 'BUY' : price < average ? 'SELL' : side
    if(next === side) continue

    const [time, open] = bars[i + 1]
    close(open, time)
    side = next
    entryPrice = open
    entryTime = time
  }

  const last = bars[bars.length - 1]
  if(last) close(last[2], last[0])
  return trades
}

export function summarize(trades: Trade[]) {
  let gross = 0, cost = 0, wins = 0, equity = 0, peak = 0, drawdown = 0
  for(const trade of trades) {
    const net = trade.gross - trade.cost
    gross += trade.gross
    cost += trade.cost
    if(net > 0) wins++
    equity += net
    peak = Math.max(peak, equity)
    drawdown = Math.max(drawdown, peak - equity)
  }
  return { count: trades.length, winRate: trades.length ? wins / trades.length : 0, gross, cost, net: gross - cost, drawdown }
}

// end(12時間の区切り)までの12時間ぶんの1分足を取得する。取得済みならキャッシュを使う
async function fetchChunk(end: number): Promise<Bar[]> {
  const file = path.join(CACHE_DIR, `${SYMBOL}-${end}.json`)
  if(fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))

  for(let attempt = 1; ; attempt++) {
    try {
      const response = await axios.get<number[][]>('https://lightchart.bitflyer.com/api/ohlc', {
        params: { symbol: SYMBOL, period: 'm', type: 'full', grouping: 1, before: end * 1000 },
        timeout: 20 * 1000
      })
      if(!Array.isArray(response.data)) throw new Error('想定外の応答です')
      const bars = response.data
        .map((row): Bar => [row[0] / 1000, row[1], row[4]])
        .filter((bar) => bar[0] > end - CHUNK && bar[0] <= end && bar[1] > 0 && bar[2] > 0)
        .sort((a, b) => a[0] - b[0])
      if(bars.length > 0) fs.writeFileSync(file, JSON.stringify(bars))
      return bars
    } catch(e) {
      if(attempt >= 3) throw e
      await new Promise<void>((resolve) => setTimeout(() => resolve(), attempt * 2000))
    }
  }
}

async function fetchMinutes(days: number): Promise<Bar[]> {
  if(!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR)
  // まだ埋まっていない最新の区切りは使わない
  const lastEnd = Math.floor((Date.now() / 1000 - 120) / CHUNK) * CHUNK
  const total = days * 2
  const chunks: Bar[][] = []
  let index = 0

  const worker = async () => {
    while(index < total) {
      const i = index++
      chunks[i] = await fetchChunk(lastEnd - (total - 1 - i) * CHUNK)
    }
  }
  const workers: Promise<void>[] = []
  for(let i = 0; i < CONCURRENCY; i++) workers.push(worker())
  await Promise.all(workers)

  return chunks.reduce((all, chunk) => all.concat(chunk), [] as Bar[])
}

function yen(value: number): string {
  return Math.round(value).toLocaleString('ja-JP')
}

function row(trades: Trade[]) {
  const s = summarize(trades)
  return {
    '取引数': s.count,
    '勝率': (s.winRate * 100).toFixed(1) + '%',
    'コスト前': yen(s.gross),
    'コスト': yen(s.cost),
    '純損益': yen(s.net),
    '最大DD': yen(s.drawdown)
  }
}

function option(name: string, defaultValue: number): number {
  const i = process.argv.indexOf('--' + name)
  if(i === -1) return defaultValue
  const value = Number(process.argv[i + 1])
  if(process.argv[i + 1] === undefined || !isFinite(value) || value < 0) throw new Error(`--${name} には0以上の数値を指定してください`)
  return value
}

async function main() {
  const days = option('days', 90)
  const cost = option('cost', 2)
  if(days < 1 || days % 1 !== 0) throw new Error('--days には1以上の整数を指定してください')

  const minutes = await fetchMinutes(days)
  if(minutes.length === 0) throw new Error('価格データを取得できませんでした')
  const first = minutes[0]
  const last = minutes[minutes.length - 1]
  const date = (time: number) => new Date((time + 9 * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' ')

  console.log(`${SYMBOL} ${date(first[0])} 〜 ${date(last[0])} (JST)`)
  console.log(`1分足 ${minutes.length}本 / 欠け ${days * 1440 - minutes.length}本(直前の終値で補完)`)
  console.log(`${VOLUME}BTC, SMA${PERIOD}, 片道コスト ${cost}bps, 金額は円`)
  console.log(`参考: 買って持ち続けた場合(コスト抜き) ${yen((last[2] - first[1]) * VOLUME)}円`)

  console.log('\n■ 足の長さごとの成績')
  const byTimeframe: { [key: string]: object } = {}
  for(const m of [1, 5, 15, 60]) {
    byTimeframe[`${m}分足`] = row(simulate(aggregate(minutes, m * 60), PERIOD, VOLUME, cost))
  }
  console.table(byTimeframe)

  const bars = aggregate(minutes, 300)

  console.log('\n■ 5分足: コストを変えた場合')
  const byCost: { [key: string]: object } = {}
  for(const c of [0, 0.5, 1, 2, 5]) {
    byCost[`片道${c}bps`] = row(simulate(bars, PERIOD, VOLUME, c))
  }
  console.table(byCost)

  console.log('\n■ 5分足: 月ごとの成績(決済した月, JST)')
  const months: { [key: string]: Trade[] } = {}
  for(const trade of simulate(bars, PERIOD, VOLUME, cost)) {
    const month = date(trade.closeTime).slice(0, 7)
    months[month] = (months[month] || []).concat(trade)
  }
  const byMonth: { [key: string]: object } = {}
  for(const month of Object.keys(months)) byMonth[month] = row(months[month])
  console.table(byMonth)

  console.log('\nファンディングレートは含みません。過去の成績は将来の利益を保証しません。')
}

if(require.main === module) {
  main().catch((e) => {
    console.error('検証に失敗しました:', e.message)
    process.exit(1)
  })
}
