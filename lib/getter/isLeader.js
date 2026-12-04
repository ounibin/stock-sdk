// const axios = require('axios')
const eastmoneyClient = require('../eastmoney/eastmoney-client.js')

const BASE_URL = 'https://push2.eastmoney.com'
const KLINE_URL = 'https://push2his.eastmoney.com'

const ALL_A_FS = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048'

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://quote.eastmoney.com/'
}

const UT = 'bd1d9ddb04089700cf9c27f6f7426281'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function request(url, params, retries = 2) {
  for (let i = 0; i <= retries; i++) {
    try {
      const { data } = await eastmoneyClient.get(url, {
        params,
        headers: HEADERS,
        timeout: 10000
      })

      return data
    } catch (err) {
      if (i === retries) throw err
      await sleep(300 * (i + 1))
    }
  }
}

// 判断市场
function getSecId(code) {
  code = String(code).padStart(6, '0')

  if (/^(6|688|689)/.test(code)) {
    return `1.${code}`
  }

  if (/^(4|8|92)/.test(code)) {
    return `0.${code}`
  }

  return `0.${code}`
}

// 获取股票所属行业
async function getIndustry(code) {
  const data = await request(`${BASE_URL}/api/qt/stock/get`, {
    secid: getSecId(code),
    fields: 'f57,f58,f127',
    ut: UT
  })

  return data?.data?.f127 || null
}

// 获取股票所属概念
async function getConcepts(code) {
  const data = await request(`${BASE_URL}/api/qt/slist/get`, {
    secid: getSecId(code),
    spt: 3,
    fields: 'f12,f14',
    ut: UT
  })

  const diff = data?.data?.diff || []

  return diff
    .map((item) => ({
      code: item.f12,
      name: item.f14
    }))
    .filter((item) => item.code && item.name)
}

// 获取板块成分股
async function getBoardStocks(boardCode) {
  const data = await request(`${BASE_URL}/api/qt/clist/get`, {
    pn: 1,
    pz: 100,
    po: 1,
    np: 1,
    fltt: 2,
    invt: 2,
    fid: 'f3',
    fs: `b:${boardCode}`,
    fields: 'f12,f13,f14,f2,f3,f6,f8',
    ut: UT
  })

  return data?.data?.diff || []
}

// 获取日K线
async function getKline(code, limit = 30) {
  const data = await request(`${KLINE_URL}/api/qt/stock/kline/get`, {
    secid: getSecId(code),
    fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt: 101,
    fqt: 1,
    beg: '20200101',
    end: '20500101',
    lmt: limit,
    ut: UT
  })

  return (data?.data?.klines || []).map((item) => {
    const arr = item.split(',')

    return {
      date: arr[0],
      open: Number(arr[1]),
      close: Number(arr[2]),
      high: Number(arr[3]),
      low: Number(arr[4]),
      volume: Number(arr[5]),
      amount: Number(arr[6]),
      amplitude: Number(arr[7]),
      pct: Number(arr[8]),
      change: Number(arr[9]),
      turnover: Number(arr[10])
    }
  })
}

// 计算指定周期涨幅
function getPeriodReturn(klines, days) {
  if (klines.length < days + 1) return null

  const latest = klines[klines.length - 1]
  const previous = klines[klines.length - 1 - days]

  if (!previous?.close || !latest?.close) return null

  return (latest.close / previous.close - 1) * 100
}

// 计算连续涨停次数
// 简易算法：涨幅达到阈值，忽略特殊涨停规则
function getLimitUpStreak(klines, name = '') {
  let streak = 0

  for (let i = klines.length - 1; i >= 0; i--) {
    const item = klines[i]

    if (!item || item.pct == null) break

    let threshold = 9.8

    if (name.includes('ST')) {
      threshold = 4.8
    } else if (/^(300|301|688|689)/.test(name)) {
      threshold = 19.8
    }

    if (item.pct >= threshold) {
      streak++
    } else {
      break
    }
  }

  return streak
}

// 排名百分位
function percentileRank(values, target) {
  const valid = values.filter((v) => v != null)

  if (!valid.length || target == null) return 0

  const count = valid.filter((v) => v <= target).length

  return count / valid.length
}

// 并发控制
async function mapLimit(list, limit, fn) {
  const results = new Array(list.length)
  let nextIndex = 0

  async function worker() {
    while (nextIndex < list.length) {
      const index = nextIndex++
      results[index] = await fn(list[index], index)
    }
  }

  const workers = Array.from({ length: Math.min(limit, list.length) }, () => worker())

  await Promise.all(workers)
  return results
}

// 计算评分
function calculateScore({ target, peers, name, turnover, amount, streak }) {
  let score = 0
  const detail = {}

  // 连板高度 20 分
  const streakScore = (Math.min(streak, 5) / 5) * 20

  detail.streak = streakScore
  score += streakScore

  // 同板块涨幅排名
  const returnWeights = [
    { key: 'r5', weight: 15 },
    { key: 'r10', weight: 15 },
    { key: 'r20', weight: 10 }
  ]

  for (const item of returnWeights) {
    const values = peers.map((p) => p[item.key])
    const rank = percentileRank(values, target[item.key])

    const value = rank * item.weight

    detail[item.key] = value
    score += value
  }

  // 成交额 15 分
  const amountRank = percentileRank(
    peers.map((p) => p.amount),
    amount
  )

  detail.amount = amountRank * 15
  score += detail.amount

  // 换手率 10 分
  const turnoverRank = percentileRank(
    peers.map((p) => p.turnover),
    turnover
  )

  detail.turnover = turnoverRank * 10
  score += detail.turnover

  // 相对板块强度 15 分
  const peerAvg = peers.reduce((sum, p) => sum + (p.r10 || 0), 0) / (peers.length || 1)

  const relativeStrength = target.r10 - peerAvg

  // 将相对强度映射至 0~15 分
  const relativeScore = Math.max(0, Math.min(15, 7.5 + relativeStrength * 0.5))

  detail.relativeStrength = relativeScore
  detail.relativeStrengthValue = relativeStrength
  score += relativeScore

  return {
    score: Number(score.toFixed(2)),
    detail
  }
}

// 主函数
async function isLeader(code) {
  code = String(code).trim().padStart(6, '0')

  if (!/^\d{6}$/.test(code)) {
    throw new Error('请输入有效的6位股票代码')
  }

  // 1. 获取行业及概念
  const [industry, concepts] = await Promise.all([getIndustry(code), getConcepts(code)])

  // 优先使用概念板块，最多分析5个
  const boards = concepts.slice(0, 5)

  // 如果概念获取失败，尝试使用行业
  if (!boards.length && industry) {
    boards.push({
      code: null,
      name: industry
    })
  }

  if (!boards.length) {
    throw new Error('无法获取股票所属行业或概念')
  }

  // 2. 获取股票K线
  const targetKlines = await getKline(code, 30)

  if (targetKlines.length < 21) {
    throw new Error('历史K线数据不足')
  }

  const latest = targetKlines[targetKlines.length - 1]

  const target = {
    r5: getPeriodReturn(targetKlines, 5),
    r10: getPeriodReturn(targetKlines, 10),
    r20: getPeriodReturn(targetKlines, 20),
    amount: latest.amount,
    turnover: latest.turnover
  }

  // 3. 获取板块成分股
  const boardMembers = []

  for (const board of boards) {
    if (!board.code) continue

    try {
      const stocks = await getBoardStocks(board.code)

      boardMembers.push({
        board,
        stocks
      })

      await sleep(100)
    } catch (err) {
      console.warn(`获取板块 ${board.name} 成分股失败:`, err.message)
    }
  }

  // 合并去重
  const stockMap = new Map()

  for (const item of boardMembers) {
    for (const stock of item.stocks) {
      stockMap.set(stock.f12, stock)
    }
  }

  stockMap.set(code, {
    f12: code,
    f14: '',
    f6: target.amount,
    f8: target.turnover
  })

  const stockList = Array.from(stockMap.values())

  // 4. 获取同板块股票历史行情
  // 限制最多40只，避免请求过多
  const sample = stockList.slice(0, 40)

  const peerData = await mapLimit(sample, 5, async (stock) => {
    if (stock.f12 === code) {
      return {
        code,
        ...target
      }
    }

    try {
      await sleep(100)

      const klines = await getKline(stock.f12, 30)

      if (klines.length < 21) return null

      const latestKline = klines[klines.length - 1]

      return {
        code: stock.f12,
        name: stock.f14,
        r5: getPeriodReturn(klines, 5),
        r10: getPeriodReturn(klines, 10),
        r20: getPeriodReturn(klines, 20),
        amount: latestKline.amount,
        turnover: latestKline.turnover
      }
    } catch (err) {
      return null
    }
  })

  const peers = peerData.filter(Boolean)

  // 5. 连板计算
  const streak = getLimitUpStreak(targetKlines, latest.name || '')

  // 6. 评分
  const result = calculateScore({
    target,
    peers,
    name: latest.name,
    turnover: target.turnover,
    amount: target.amount,
    streak
  })

  // 7. 判断
  const isLeaderStock = result.score >= 80

  return {
    code,
    industry,
    concepts: concepts.map((item) => item.name),
    isLeader: isLeaderStock,
    score: result.score,
    level: result.score >= 85 ? '核心龙头候选' : result.score >= 70 ? '强势前排' : result.score >= 55 ? '活跃强势股' : '普通股票',
    streak,
    indicators: target,
    detail: result.detail,
    analyzedAt: new Date().toISOString()
  }
}

module.exports = isLeader
// 参考https://chatgpt.com/s/t_6b0aa9b47d888191bae16b3b4a730c68

if (require.main === module) {
  module.exports('000001').then((res) => {
    console.log(res)
  })
}
