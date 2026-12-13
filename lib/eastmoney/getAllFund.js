const dayjs = require('dayjs')
const emFetch = require('./utils/eastmoneyFetch')

const API_URL = 'https://push2.eastmoney.com/api/qt/stock/get'
const FIELDS = 'f48,f113,f114,f115,f137,f138,f139,f140,f141,f142,f143,f144,f145,f146,f147,f148,f149'

const MARKETS = [
  { market: 'SH', marketName: '沪市', secid: '1.000001' },
  { market: 'SZ', marketName: '深市', secid: '0.399001' },
  { market: 'BJ', marketName: '北交所', secid: '0.899050' }
]

const FIELD_MAP = {
  f48: 'totalAmount',
  f113: 'upCount',
  f114: 'downCount',
  f115: 'flatCount',
  f137: 'mainNetInflow',
  f138: 'extraLargeInflow',
  f139: 'extraLargeOutflow',
  f140: 'extraLargeNetInflow',
  f141: 'largeInflow',
  f142: 'largeOutflow',
  f143: 'largeNetInflow',
  f144: 'mediumInflow',
  f145: 'mediumOutflow',
  f146: 'mediumNetInflow',
  f147: 'smallInflow',
  f148: 'smallOutflow',
  f149: 'smallNetInflow'
}

function toNumber(value, field, marketName) {
  if (value === null || value === undefined || value === '') return null

  const number = Number(value)
  if (!Number.isFinite(number)) {
    throw new Error(`${marketName}资金数据字段 ${field} 无效: ${value}`)
  }
  return Math.round(number)
}

function mergeAllFund(data) {
  const res = {}

  for (const item of data) {
    for (const [key, value] of Object.entries(item)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        res[key] = (res[key] || 0) + value
      }
    }
  }

  return { ...res, date: dayjs().format('YYYYMMDD') }
}

module.exports = async function () {
  const results = []

  // 复用东财请求封装的限速机制，按市场串行请求。
  for (const market of MARKETS) {
    const response = await emFetch.get(API_URL, {
      params: {
        secid: market.secid,
        fltt: 2,
        fields: FIELDS
      }
    })

    const raw = response.data && response.data.data
    if (!raw) {
      throw new Error(`获取${market.marketName}资金流向失败：东方财富未返回市场数据`)
    }

    const item = {
      market: market.market,
      marketName: market.marketName,
      secid: market.secid
    }

    for (const [sourceField, targetField] of Object.entries(FIELD_MAP)) {
      item[targetField] = toNumber(raw[sourceField], sourceField, market.marketName)
    }

    results.push(item)
  }

  return mergeAllFund(results)
}

if (require.main === module) {
  module.exports().then((res) => {
    console.log(res)
  })
}
