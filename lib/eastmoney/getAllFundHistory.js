/**
 * 东方财富：沪深北三市历史日线资金流
 *
 * 接口：https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get
 * 与实时快照接口（push2/qt/stock/get）共用同一套 secid，两源实测同口径：
 * 2026-12-11 沪 -9587499008 / 深 -13331210240 / 北 -67773408，与实时 f137 逐一相等。
 *
 * 历史接口只提供 5 个净流入字段，成交额与涨跌家数拿不到（由 common/tushare 补）。
 */

const emFetch = require('./utils/eastmoneyFetch')

const HISTORY_API = 'https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get'
const HISTORY_FIELDS1 = 'f1,f2,f3,f7'
const HISTORY_FIELDS2 = 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65'
const HISTORY_UT = 'b2884a393a59ad64002292a3e90d46a5'

const MARKETS = [
  { market: 'SH', marketName: '沪市', secid: '1.000001' },
  { market: 'SZ', marketName: '深市', secid: '0.399001' },
  { market: 'BJ', marketName: '北交所', secid: '0.899050' }
]

// klines 每行是 CSV，列下标已用「主力 = 大单 + 超大单」恒等式交叉验证
const COL = {
  DATE: 0, // YYYY-MM-DD
  MAIN_NET: 1, // 主力净流入
  SMALL_NET: 2, // 小单净流入
  MEDIUM_NET: 3, // 中单净流入
  LARGE_NET: 4, // 大单净流入
  EXTRA_LARGE_NET: 5 // 超大单净流入
}
// 6~10 为各档净占比，11 为收盘价，12 为涨跌幅，与 all-fund 无关

const NET_FIELDS = ['mainNetInflow', 'smallNetInflow', 'mediumNetInflow', 'largeNetInflow', 'extraLargeNetInflow']

/**
 * 统一为 YYYYMMDD，非法返回空串
 */
function normalizeDate(value) {
  const str = String(value === undefined || value === null ? '' : value).replace(/-/g, '')
  return /^\d{8}$/.test(str) ? str : ''
}

/**
 * 金额转整数元，非数字返回 null（null 不参与求和，避免把缺失当 0）
 */
function toAmount(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number) : null
}

/**
 * 解析 klines 的一行
 * @param {String} line CSV 行
 * @returns {Object|null} { date, mainNetInflow, ... }；日期非法返回 null
 */
function parseLine(line) {
  const cols = String(line === undefined || line === null ? '' : line).split(',')
  const date = normalizeDate(cols[COL.DATE])
  if (!date) return null

  return {
    date,
    mainNetInflow: toAmount(cols[COL.MAIN_NET]),
    smallNetInflow: toAmount(cols[COL.SMALL_NET]),
    mediumNetInflow: toAmount(cols[COL.MEDIUM_NET]),
    largeNetInflow: toAmount(cols[COL.LARGE_NET]),
    extraLargeNetInflow: toAmount(cols[COL.EXTRA_LARGE_NET])
  }
}

/**
 * 拉取单个市场的历史资金流
 * @param {Object} market 市场配置
 * @param {Number} lmt 条数
 * @returns {Promise<Array<Object>>} 解析后的行
 */
async function fetchMarket(market, lmt) {
  const response = await emFetch.get(HISTORY_API, {
    params: {
      lmt: lmt,
      klt: 101,
      fields1: HISTORY_FIELDS1,
      fields2: HISTORY_FIELDS2,
      secid: market.secid,
      ut: HISTORY_UT
    }
  })

  const raw = response && response.data && response.data.data
  if (!raw || !Array.isArray(raw.klines)) {
    throw new Error(`${market.marketName}历史资金流无数据`)
  }

  return raw.klines.map(parseLine).filter(Boolean)
}

/**
 * 取最近 lmt 个交易日的三市合并资金流
 * @param {Number} lmt 交易日条数，默认 15，上限 500
 * @returns {Promise<Object>} { records: 按 date 升序的数组, notes: 数据缺失说明 }
 */
async function getAllFundHistory(lmt = 15) {
  const size = Math.min(Math.max(Number(lmt) || 15, 1), 500)
  const byDate = new Map()
  const notes = []

  // 三市场必须串行：emFetch 全局队列已强制 1.5s 间隔，这里用 for...of 保证顺序发起
  for (const market of MARKETS) {
    let rows = []
    try {
      rows = await fetchMarket(market, size)
    } catch (error) {
      notes.push(`${market.marketName}历史资金流拉取失败：${error.message}`)
      continue
    }

    if (!rows.length) {
      notes.push(`${market.marketName}历史资金流返回空`)
      continue
    }

    for (const row of rows) {
      if (!byDate.has(row.date)) {
        byDate.set(row.date, { date: row.date, markets: [] })
      }
      byDate.get(row.date).markets.push(row)
    }
  }

  const records = Array.from(byDate.values())
    .map((item) => {
      const record = { date: item.date }
      for (const field of NET_FIELDS) {
        let sum = null
        for (const row of item.markets) {
          const value = row[field]
          if (typeof value === 'number' && Number.isFinite(value)) {
            sum = (sum === null ? 0 : sum) + value
          }
        }
        record[field] = sum
      }
      // 该日期实际有几个市场有数据，用于上层判断数据是否完整
      record.marketCount = item.markets.length
      return record
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

  return { records, notes }
}

module.exports = getAllFundHistory

if (require.main === module) {
  module.exports().then((res) => {
    console.log(res)
  })
}
