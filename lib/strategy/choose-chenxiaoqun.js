/**
 * 陈小群选股策略（漏斗过滤，按日期回测版）
 *
 * 入参日期（如 20261126），用当日收盘后的历史数据做漏斗过滤选股，
 * 精简出最多 3 只备选。与实时版（choose-chenxiaoqun1 copy.js）同一套条件，
 * 区别在于本版本支持任意历史交易日回测。
 *
 * 漏斗流程（逐层过滤）：
 *   全市场 -> 剔除科创/北交所/B股/ST -> 当日涨幅榜前 20
 *   -> 条件一：流动性充足，单日成交额不低于 20 亿
 *   -> 条件二：市值适中，流通盘 50~300 亿，兼顾弹性与稳定
 *   -> 条件三：人气充沛，能带动板块批量跟风涨停（所属板块当日涨停家数 >= 3）
 *   -> 条件四：题材真实可查，行业命中政策/产业风口白名单，拒绝伪概念
 *   -> 最终最多 3 只备选
 *
 * 数据来源（均为收盘后口径，支持历史日期）：
 * - 行情（收盘价/涨幅/成交额）：tushare daily（amount 单位为千元）
 * - 流通市值：tushare daily_basic（circ_mv 单位为万元，token 限额 1 次/小时，按日期缓存；
 *   限额用尽时自动降级为东财快照估算：流通股本(f21/f2) x 当日收盘价）
 * - 名称/东财行业：东方财富 clist 全市场快照（缓存 7 天）：
 *   f14 名称、f100 行业（与涨停池 hybk 同口径）
 * - 板块涨停家数：东方财富涨停池（历史数据约保留 1 个月）
 *
 * @async
 * @param {string|number} date - 交易日期，格式 YYYYMMDD（例如：'20261126'）
 * @returns {Promise<Array<Object>>} 最终备选股票列表（同时写入 resData 目录的 ebk 文件）；
 *                                   无符合条件的股票或数据不可用时返回空数组
 * @throws {TypeError} 当日期格式不是 YYYYMMDD 时抛出错误
 *
 * @example
 * const main = require('./lib/strategy/choose-chenxiaoqun.js')
 * const list = await main('20261126')
 *
 * @example
 * // 命令行直接运行：node lib/strategy/choose-chenxiaoqun.js 20261125
 */
const dayjs = require('dayjs')
const path = require('path')
const fs = require('fs')
const axios = require('axios')
const translateListToString = require('../utils/translateListToString.js')

/* ==================== 可调参数 ==================== */

const TUSHARE_API_TOKEN = process.env.TUSHARE_API_TOKEN
const TUSHARE_API_URL = 'http://api.waditu.com'

// 日常选股只看当日涨幅榜前 20
const TOP_GAINER_COUNT = 20
// 条件一：单日成交额下限 20 亿
const MIN_AMOUNT_YI = 20
// 条件二：流通市值区间 50 ~ 300 亿
const MIN_CIRC_MV_YI = 50
const MAX_CIRC_MV_YI = 300
// 条件三：板块内当日涨停家数达到该值视为“批量跟风涨停”
const MIN_SECTOR_ZT_COUNT = 3
// 最终精简的备选数量
const FINAL_COUNT = 3
// 东财快照（名称/行业/流通股本）缓存有效期（天）
const SNAPSHOT_TTL_DAYS = 7

// 条件四：政策/产业风口白名单（可随最新政策风口增删），白名单之外一律视为伪概念
const REAL_THEME_KEYWORDS = [
  '半导体及元件',
  '电池',
  '光伏设备',
  '风电设备',
  '电网设备',
  '汽车整车',
  '自动化设备',
  '软件开发',
  '计算机设备',
  '医疗器械'
]

// 只保留沪深主板 + 创业板的 A 股（60x/00x/30x），
// 其余（科创 688/689、北交所 4x/8x/92x、B股 900/200）一律不在候选范围
const KEEP_CODE_RE = /^(60[0135]|00[0123]|30[012])/

/* ==================== 四个选股条件 ==================== */

/**
 * 条件一：流动性充足，单日成交额不低于 20 亿
 * @param {Object} stock 行情行，amountYi 为成交额（亿元）
 * @returns {Boolean}
 */
function isLiquidityOK(stock) {
  return Number(stock.amountYi) >= MIN_AMOUNT_YI
}

/**
 * 条件二：市值适中，流通盘 50~300 亿，兼顾弹性与稳定
 * @param {Object} stock 行情行，circMvYi 为流通市值（亿元）
 * @returns {Boolean}
 */
function isMarketCapOK(stock) {
  const circMvYi = Number(stock.circMvYi)
  return circMvYi >= MIN_CIRC_MV_YI && circMvYi <= MAX_CIRC_MV_YI
}

/**
 * 查询某行业当日涨停家数（涨停池的板块名可能被截断为前 4 个字，
 * 如“计算机设”，用前后缀匹配对齐完整行业名，取命中板块里的最大家数）
 * @param {String} industry 个股行业（东财 f100，与涨停池 hybk 同口径）
 * @param {Map<String, Number>} ztCountMap 板块 -> 当日涨停家数
 * @returns {Number}
 */
function getSectorZtCount(industry, ztCountMap) {
  if (!industry) return 0
  let count = 0
  for (const [hybk, c] of ztCountMap.entries()) {
    if (industry.startsWith(hybk) || hybk.startsWith(industry)) {
      count = Math.max(count, c)
    }
  }
  return count
}

/**
 * 条件三：人气充沛，能带动板块批量跟风涨停（所属板块当日涨停家数 >= MIN_SECTOR_ZT_COUNT）
 * @param {String} industry 个股所属行业
 * @param {Map<String, Number>} ztCountMap 板块 -> 当日涨停家数
 * @returns {Boolean}
 */
function isSectorHot(industry, ztCountMap) {
  return getSectorZtCount(industry, ztCountMap) >= MIN_SECTOR_ZT_COUNT
}

/**
 * 条件四：题材真实可查，依托政治和产业风口，拒绝伪概念
 * 行业命中白名单关键词才放行；蹭热点小概念、壳资源、摘帽等不在白名单，直接拒绝
 * @param {String} industry 个股所属行业
 * @returns {Boolean}
 */
function isRealTheme(industry) {
  if (!industry) return false
  return REAL_THEME_KEYWORDS.some((keyword) => industry.includes(keyword))
}

/* ==================== 数据获取辅助 ==================== */

/**
 * 调用 tushare pro 接口
 * @param {String} apiName 接口名，如 daily / daily_basic
 * @param {Object} params 业务参数
 * @param {String} fields 所需字段（返回的 items 数组按此字段顺序排列）
 * @returns {Promise<Array<Array>>} items 二维数组；失败返回空数组
 */
async function fetchTushare(apiName, params, fields) {
  try {
    const res = await axios.post(TUSHARE_API_URL, {
      api_name: apiName,
      token: TUSHARE_API_TOKEN,
      params,
      fields
    })
    if (res.data && res.data.data && Array.isArray(res.data.data.items)) {
      return res.data.data.items
    }
    console.error(`获取tushare ${apiName}出错:`, (res.data && res.data.msg) || '响应无数据')
    return []
  } catch (error) {
    console.error(`获取tushare ${apiName}出错:`, error.message)
    return []
  }
}

/**
 * 获取指定交易日的全市场行情（收盘价/涨幅/成交额）与流通市值。
 * 行情与流通市值分两个缓存文件独立存取：
 * - 行情(daily)接口限额宽松，数据不可用时选股直接终止
 * - 流通市值(daily_basic)接口 token 限额 1 次/小时，取不到时返回 null，
 *   由调用方降级为东财快照估算，下次运行（限额恢复后）可补上精确值
 * @param {String} dateStr 日期，YYYYMMDD
 * @returns {Promise<Object>} { rows, circMvMap, circMvFromTushare }
 */
async function getMarketData(dateStr) {
  // 行情：缓存 -> 接口
  let rows
  try {
    rows = require(`./data/chenxiaoqunDaily${dateStr}.json`)
    console.log(`${dateStr} 行情命中本地缓存(${rows.length}条)`)
  } catch (error) {
    const items = await fetchTushare('daily', { trade_date: dateStr }, 'ts_code,trade_date,close,pre_close,pct_chg,amount')
    if (!items.length) return { rows: [], circMvMap: null, circMvFromTushare: false }
    rows = items
      .map((row) => ({
        code: String(row[0]).slice(0, 6),
        close: row[2],
        pctChg: typeof row[4] === 'number' ? row[4] : null,
        amountYi: round2((Number(row[5]) || 0) / 100000) // 成交额：千元 -> 亿元
      }))
      .filter((row) => row.pctChg !== null)
    fs.writeFileSync(path.join(__dirname, `data/chenxiaoqunDaily${dateStr}.json`), JSON.stringify(rows))
    console.log(`行情(${dateStr})共 ${rows.length} 条，已缓存`)
  }

  // 流通市值：缓存 -> 接口（取不到时返回 null，走降级估算）
  let circMvMap = null
  let circMvFromTushare = false
  try {
    circMvMap = new Map(Object.entries(require(`./data/chenxiaoqunCircMv${dateStr}.json`)))
    console.log(`${dateStr} 流通市值命中本地缓存(${circMvMap.size}条)`)
    circMvFromTushare = true
  } catch (error) {
    const basicItems = await fetchTushare('daily_basic', { trade_date: dateStr }, 'ts_code,circ_mv')
    if (basicItems.length) {
      circMvMap = new Map()
      basicItems.forEach((row) => {
        circMvMap.set(String(row[0]).slice(0, 6), round2((Number(row[1]) || 0) / 10000)) // 万元 -> 亿元
      })
      fs.writeFileSync(path.join(__dirname, `data/chenxiaoqunCircMv${dateStr}.json`), JSON.stringify(Object.fromEntries(circMvMap)))
      console.log(`流通市值(${dateStr})共 ${circMvMap.size} 条，已缓存`)
      circMvFromTushare = true
    } else {
      console.warn(`流通市值接口不可用(${dateStr})，将用东财快照估算流通市值`)
    }
  }

  return { rows, circMvMap, circMvFromTushare }
}

/**
 * 获取东方财富 clist 全市场快照：f14 名称、f100 行业、
 * f2 现价与 f21 流通市值（现值）。缓存 7 天（SNAPSHOT_TTL_DAYS）。
 * 其中 流通股本 = f21/f2（现价口径），用于历史流通市值的降级估算。
 * @returns {Promise<Map<String, Object>>} code -> { name, industry, floatShares }
 */
async function getStockSnapshot() {
  const cachePath = path.join(__dirname, 'data/chenxiaoqunSnapshot.json')
  const now = dayjs()
  try {
    const cached = require(cachePath)
    if (cached && cached.fetchedAt && now.diff(dayjs(String(cached.fetchedAt), 'YYYYMMDDHHmm'), 'day', true) < SNAPSHOT_TTL_DAYS) {
      console.log(`东财快照命中本地缓存(${Object.keys(cached.stocks).length}条, 抓取于 ${cached.fetchedAt})`)
      return cached.stocks
    }
    console.log('东财快照缓存已过期，重新抓取...')
  } catch (error) {
    // 无缓存，继续抓取
  }

  // 沪深 A 股（含科创），北交所/B股 不在 fs 范围内
  const FS = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23'
  const PAGE_SIZE = 100 // clist 单页上限 100 条
  const MAX_PAGES = 80
  const pageParams = []
  for (let pn = 1; pn <= MAX_PAGES; pn++) {
    pageParams.push(
      new URLSearchParams({
        pn: String(pn),
        pz: String(PAGE_SIZE),
        po: '0',
        np: '1',
        ut: 'bd1d9ddb04089700cf9c27f6f7426281',
        fltt: '2',
        invt: '2',
        fid: 'f12',
        fs: FS,
        fields: 'f12,f14,f2,f21,f100'
      }).toString()
    )
  }

  const stocks = {}
  const seen = new Set()
  // 单页抓取：最多重试 3 次。东财对高频请求会直接断连(socket hang up)，
  // 因此整页串行 + 失败页整轮重试，保证快照完整
  const fetchPage = async (qs) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await axios.get(`https://push2.eastmoney.com/api/qt/clist/get?${qs}`, {
          headers: { Referer: 'https://quote.eastmoney.com/', 'User-Agent': 'Mozilla/5.0' },
          timeout: 10000
        })
        const diff = res.data && res.data.data && Array.isArray(res.data.data.diff) ? res.data.data.diff : []
        diff.forEach((r) => {
          const code = String(r.f12 || '')
          if (!code || seen.has(code)) return
          seen.add(code)
          // 停牌/退市股字段为 '-'，一律置空；流通股本 = 流通市值(元)/现价(元)
          const f2 = typeof r.f2 === 'number' ? r.f2 : null
          const f21 = typeof r.f21 === 'number' ? r.f21 : null
          stocks[code] = {
            name: typeof r.f14 === 'string' ? r.f14 : '',
            industry: r.f100 && r.f100 !== '-' ? r.f100 : '',
            floatShares: f2 && f21 ? f21 / f2 : null
          }
        })
        return true
      } catch (error) {
        if (attempt === 3) return false
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
      }
    }
    return false
  }

  // 串行分页抓取（页间间隔 200ms 控制节奏），失败页整轮重试，最多 3 轮
  let pending = pageParams
  for (let round = 1; round <= 3 && pending.length; round++) {
    const failed = []
    for (const qs of pending) {
      if (!(await fetchPage(qs))) failed.push(qs)
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    pending = failed
    if (pending.length && round < 3) {
      console.log(`东财快照第 ${round} 轮抓取后仍有 ${pending.length} 页失败，开始第 ${round + 1} 轮重试...`)
    }
  }
  if (pending.length) {
    console.warn(`东财快照共有 ${pending.length} 页抓取失败，这些页的股票将缺少名称/行业信息`)
  }

  if (!Object.keys(stocks).length) {
    throw new Error('东财快照抓取失败（无数据），请检查网络')
  }
  fs.writeFileSync(cachePath, JSON.stringify({ fetchedAt: now.format('YYYYMMDDHHmm'), stocks }))
  console.log(`东财快照抓取完成，共 ${Object.keys(stocks).length} 条，已缓存 7 天`)
  return stocks
}

/**
 * 获取指定日期的涨停池（每条含 code(c)、名称(n)、行业板块(hybk)、连板数(lbc) 等字段）
 * @param {String} dateStr 日期，YYYYMMDD
 * @returns {Promise<Array<Object>>} 涨停股列表；获取失败返回空数组
 */
async function getZTPool(dateStr) {
  const params = new URLSearchParams({
    ut: '7eea3edcaed734bea9cbfc24409ed989',
    dpt: 'wz.ztzt',
    Pageindex: '0',
    pagesize: '10000',
    sort: 'fbt:asc',
    date: dateStr
  })
  const url = `https://push2ex.eastmoney.com/getTopicZTPool?${params}`
  try {
    const res = await axios.get(url, {
      headers: {
        Referer: 'https://quote.eastmoney.com/ztb/',
        'User-Agent': 'Mozilla/5.0'
      }
    })
    return (res.data && res.data.data && res.data.data.pool) || []
  } catch (error) {
    console.error(`获取涨停池(${dateStr})出错:`, error.message)
    return []
  }
}

/* ==================== 主流程 ==================== */

async function main(date) {
  const dateStr = String(date)
  if (!/^\d{8}$/.test(dateStr)) {
    throw new TypeError('date 应为 YYYYMMDD 格式，如 20261126')
  }
  // 当日行情需等收盘数据生成（tushare 17:00 后可用），历史日期不限
  if (dateStr === dayjs().format('YYYYMMDD') && dayjs().hour() < 17) {
    console.log('当日行情需在 17:00 数据更新后再运行，或改为传入历史日期回测')
    return []
  }

  console.log(`====== 陈小群选股策略·漏斗过滤(${dateStr}) ======`)

  // 1. 全市场行情 + 流通市值（tushare daily/daily_basic，独立缓存）
  const { rows, circMvMap, circMvFromTushare } = await getMarketData(dateStr)
  if (!rows.length) {
    console.warn(`${dateStr} 无行情数据（可能为非交易日、未来日期或数据未生成），选股终止`)
    return []
  }

  // 2. 东财全市场快照（名称/行业/流通股本，缓存 7 天）
  const snapshot = await getStockSnapshot()

  // 3. 剔除科创/北交所/B股、ST/退市（次新股不剔除）
  const universe = rows.filter((row) => {
    const stock = snapshot[row.code] || {}
    if (!KEEP_CODE_RE.test(row.code)) return false // 科创/北交所/B股
    if (/ST|退/.test(stock.name || '')) return false // ST/退市整理（快照缺失时保留，只按正面证据剔除）
    return true
  })
  console.log(`全市场 ${rows.length} 只，剔除科创/北交所/B股/ST 后剩 ${universe.length} 只（保留次新股）`)

  // 4. 当日涨幅榜前 20（漏斗入口）；流通市值优先用 tushare 精确值，否则用东财快照估算
  const top20 = universe
    .slice()
    .sort((a, b) => b.pctChg - a.pctChg)
    .slice(0, TOP_GAINER_COUNT)
  console.log(`涨幅榜前${TOP_GAINER_COUNT}：`)
  top20.forEach((item, index) => {
    const stock = snapshot[item.code] || {}
    const circMv =
      circMvMap && circMvMap.get(item.code) !== undefined
        ? circMvMap.get(item.code)
        : stock.floatShares
          ? round2((stock.floatShares * item.close) / 1e8)
          : 0
    item.circMvYi = circMv
    const name = stock.name || item.code
    // console.log(`  ${index + 1}. ${name}(${item.code}) 涨幅${item.pctChg.toFixed(2)}% 成交额${item.amountYi.toFixed(2)}亿 流通市值${circMv.toFixed(1)}亿`)
  })

  // 5. 条件一 + 条件二：流动性、市值
  let candidates = top20.filter((item) => isLiquidityOK(item) && isMarketCapOK(item))
  console.log(
    `通过流动性(≥${MIN_AMOUNT_YI}亿)+市值(${MIN_CIRC_MV_YI}~${MAX_CIRC_MV_YI}亿)筛选：${candidates.length} 只 ->`,
    candidates.map((item) => (snapshot[item.code] || {}).name || item.code).join('、') || '无'
  )

  if (!candidates.length) {
    console.log('没有符合条件的备选股票')
    return []
  }

  // 6. 补充板块人气数据：当日涨停池按行业板块计数
  const pool = await getZTPool(dateStr)
  if (!pool.length) {
    console.warn(`涨停池(${dateStr})为空：可能为非交易日，或已超出东财涨停池约 1 个月的历史保留范围，条件三将全部无法通过`)
  }
  const ztCountMap = new Map()
  pool.forEach((item) => {
    const hybk = item.hybk || ''
    ztCountMap.set(hybk, (ztCountMap.get(hybk) || 0) + 1)
  })
  // 涨停股直接用涨停池自带的行业字段，非涨停股用东财快照 f100 行业（同一东财口径）
  const poolByCode = new Map(pool.map((item) => [String(item.c), item]))
  candidates.forEach((item) => {
    const poolItem = poolByCode.get(item.code)
    item.lbc = poolItem ? Number(poolItem.lbc) || 0 : 0 // 连板数，非涨停股为 0
    item.industry = (poolItem && poolItem.hybk) || (snapshot[item.code] || {}).industry || ''
    item.sectorZtCount = getSectorZtCount(item.industry, ztCountMap)
    item.name = (snapshot[item.code] || {}).name || item.code
  })

  // 7. 条件三 + 条件四：板块人气、题材真实性
  candidates = candidates.filter((item) => {
    const sectorHot = isSectorHot(item.industry, ztCountMap)
    const realTheme = isRealTheme(item.industry)
    console.log(
      `  [${item.name}] 行业=${item.industry || '未知'} 板块涨停${item.sectorZtCount}家${sectorHot ? '✓' : '✗'} 题材白名单${realTheme ? '命中✓' : '未命中✗'}`
    )
    return sectorHot && realTheme
  })

  // 8. 精简 3 只备选并保存
  const resList = candidates.slice(0, FINAL_COUNT)
  console.log(`====== 最终备选（${resList.length} 只）======`)
  resList.forEach((item, index) => {
    console.log(
      `备选${index + 1}：${item.name}(${item.code}) 涨幅${item.pctChg.toFixed(2)}% 行业=${item.industry} ` +
        `成交额${item.amountYi.toFixed(2)}亿 流通市值${item.circMvYi.toFixed(1)}亿 板块涨停${item.sectorZtCount}家${item.lbc ? ` 连板${item.lbc}` : ''}`
    )
  })

  const filePath = path.join(__dirname, `resData/chenxiaoqun备选${dateStr}.ebk`)
  fs.writeFileSync(filePath, translateListToString(resList))

  return resList
}

/** 保留两位小数 */
function round2(v) {
  return Math.round(v * 100) / 100
}

module.exports = main

if (require.main === module) {
  module.exports('20261126').catch(console.error)
}
