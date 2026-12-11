const axios = require('axios')
const dayjs = require('dayjs')
const customParseFormat = require('dayjs/plugin/customParseFormat')

dayjs.extend(customParseFormat)

const KLINE_URL = 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData'
const KLINE_LIMIT = 1023

function getSymbol(code) {
  const stockCode = String(code).trim()
  if (!/^\d{1,6}$/.test(stockCode)) {
    throw new TypeError('code 应为 1 至 6 位数字股票代码')
  }

  const normalizedCode = stockCode.padStart(6, '0')
  const exchange = /^[69]/.test(normalizedCode) ? 'sh' : 'sz'
  return { code: normalizedCode, symbol: `${exchange}${normalizedCode}` }
}

/**
 * 使用新浪财经日线计算指定日期的 MACD。
 * @param {string|number} code 股票代码，如 000001 或 600519
 * @param {string|number} [dateStr] 日期，格式 YYYYMMDD；默认当天
 * @returns {Promise<{code: string, date: string, dif: number, dea: number, macd: number}|null>}
 */
async function getMACD(code, dateStr = dayjs().format('YYYYMMDD')) {
  if (code === undefined || code === null || String(code).trim() === '') {
    throw new TypeError('code 不能为空')
  }

  const { code: stockCode, symbol } = getSymbol(code)
  const date = String(dateStr)
  if (!dayjs(date, 'YYYYMMDD', true).isValid()) {
    throw new TypeError('dateStr 应为有效的 YYYYMMDD 日期')
  }

  const { data } = await axios.get(KLINE_URL, {
    params: {
      symbol,
      scale: 240,
      ma: 'no',
      datalen: KLINE_LIMIT
    },
    timeout: 15000
  })

  if (!Array.isArray(data)) {
    throw new Error('新浪财经返回了无效的日线数据')
  }

  const candles = data
    .map((item) => ({
      date: dayjs(item.day, 'YYYY-MM-DD', true),
      close: Number(item.close)
    }))
    .filter((item) => item.date.isValid() && Number.isFinite(item.close))

  const multiplier12 = 2 / 13
  const multiplier26 = 2 / 27
  const multiplier9 = 2 / 10
  let ema12
  let ema26
  let dea
  let result = null

  for (const candle of candles) {
    ema12 = ema12 === undefined ? candle.close : (candle.close - ema12) * multiplier12 + ema12
    ema26 = ema26 === undefined ? candle.close : (candle.close - ema26) * multiplier26 + ema26
    const dif = ema12 - ema26
    dea = dea === undefined ? dif : (dif - dea) * multiplier9 + dea
    const candleDate = candle.date.format('YYYYMMDD')

    if (candleDate === date) {
      result = {
        code: stockCode,
        date,
        dif: Number(dif.toFixed(4)),
        dea: Number(dea.toFixed(4)),
        macd: Number(((dif - dea) * 2).toFixed(4))
      }
    }

    if (candleDate > date) break
  }

  return result
}

module.exports = getMACD

if (require.main === module) {
  module.exports('603160', '20261209').then((res) => {
    console.log(JSON.stringify(res, null, 2))
  })
}
