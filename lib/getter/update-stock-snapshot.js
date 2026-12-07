const axios = require('axios')
const fs = require('fs')
const path = require('path')

const CLIST_URL = 'https://push2.eastmoney.com/api/qt/clist/get'

const STOCK_URL = 'https://push2.eastmoney.com/api/qt/stock/get'

const SLIST_URL = 'https://push2.eastmoney.com/api/qt/slist/get'

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  // Referer: 'https://quote.eastmoney.com/'
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 判断股票市场
 * 6开头沪市，其余普通A股按深市编码
 * BJ股票这里按特殊代码补充
 */
function getSecId(code) {
  code = String(code).trim()

  if (/^(4|8|92)/.test(code)) {
    return `0.${code}`
  }

  if (code.startsWith('6')) {
    return `1.${code}`
  }

  return `0.${code}`
}

/**
 * 请求封装
 */
async function request(url, params, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const urlStr = `${url}?${new URLSearchParams(params).toString()}`
      const { data } = await axios.get(urlStr, {
        // headers: HEADERS,
        timeout: 15000
      })

      return data
    } catch (error) {
      if (i === retries - 1) {
        throw error
      }

      await sleep(500 * (i + 1))
    }
  }
}

/**
 * 获取全 A 股列表
 */
async function getAllStocks() {
  // const fsExpr = 'm:1+t:2,m:1+t:23,m:0+t:6,m:0+t:80,m:0+t:81'
  const fsExpr = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048'
  /**
   * 'f2', // 最新价
   * 'f3', // 涨跌幅
   * 'f4', // 涨跌额
   * 'f5', // 成交量
   * 'f6', // 成交额
   * 'f7', // 振幅
   * 'f8', // 换手率
   * 'f9', // 动态市盈率
   * 'f10', // 量比
   * 'f12', // 股票代码
   * 'f14', // 股票名称
   * 'f15', // 最高价
   * 'f16', // 最低价
   * 'f17', // 今开
   * 'f18', // 昨收
   * 'f20', // 总市值
   * 'f21' // 流通市值
   * 'f23', // 市净率（PB）
   * 'f26', // 上市上市日期
   */
  const fields = 'f12,f14,f20,f21'
  // 'f20', // 总市值
  // 'f21' // 流通市值

  const pageSize = 100
  let page = 1
  let total = 0
  const stocks = []

  while (true) {
    console.log(`获取股票列表第 ${page} 页`)

    const data = await request(CLIST_URL, {
      pn: page,
      pz: pageSize,
      po: 1,
      np: 1,
      fid: 'f12',
      fs: fsExpr,
      fields,
      fltt: 2,
      invt: 2
    })

    const diff = data?.data?.diff || []

    if (page === 1) {
      total = data?.data?.total || 0
    }

    if (!diff.length) {
      break
    }

    stocks.push(
      ...diff.map((item) => ({
        code: item.f12,
        name: item.f14,
        marketValueYi: +(item.f20 / 1e8).toFixed(2),
        floatMarketValueYi: +(item.f21 / 1e8).toFixed(2)
      }))
    )

    if (stocks.length >= total || diff.length < pageSize) {
      break
    }

    page++
    await sleep(400)
  }

  // 去重
  const map = new Map()

  for (const stock of stocks) {
    map.set(stock.code, stock)
  }

  return [...map.values()]
}

/**
 * 获取单只股票所属行业
 */
async function getIndustry(code) {
  const data = await request(STOCK_URL, {
    secid: getSecId(code),
    fields: 'f57,f58,f127'
  })

  return data?.data?.f127 || ''
}

/**
 * 获取单只股票所属板块/概念
 */
async function getConcepts(code) {
  const data = await request(SLIST_URL, {
    secid: getSecId(code),
    spt: 3,
    pi: 0,
    pz: 200,
    po: 1,
    fields: 'f12,f14,f3,f128'
  })

  const diff = data?.data?.diff || []

  const items = Array.isArray(diff) ? diff : Object.values(diff)

  return items.map((item) => item.f14)
}

/**
 * 并发控制
 */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let nextIndex = 0

  async function worker() {
    while (true) {
      const index = nextIndex++

      if (index >= items.length) {
        break
      }

      results[index] = await fn(items[index], index)
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker())

  await Promise.all(workers)

  return results
}

/**
 * 批量获取全 A 股行业 + 概念
 */
async function getAllStockSectorInfo({ concurrency = 5, delay = 300 } = {}) {
  const stocks = await getAllStocks()

  console.log(`共获取 ${stocks.length} 只股票`)

  let completed = 0

  const result = await mapLimit(stocks, concurrency, async (stock) => {
    try {
      const [industry, concepts] = await Promise.all([getIndustry(stock.code), getConcepts(stock.code)])

      completed++

      if (completed % 50 === 0) {
        console.log(`进度: ${completed}/${stocks.length}`)
      }

      await sleep(delay)

      return {
        ...stock,
        industry,
        concepts
      }
    } catch (error) {
      completed++

      console.error(`获取 ${stock.code} ${stock.name} 失败:`, error.message)

      return {
        ...stock,
        industry: '',
        concepts: [],
        error: error.message
      }
    }
  })

  return result
}

module.exports = {
  getAllStocks,
  getIndustry,
  getConcepts,
  getAllStockSectorInfo
}

if (require.main === module) {
  getAllStockSectorInfo({
    concurrency: 5
  }).then((res) => {
    console.log(JSON.stringify(res, null, 2))
    fs.writeFileSync(path.join(__dirname, 'STOCK_SNAPSHOT.json'), JSON.stringify(res, null, 2), 'utf8')
  })
}
