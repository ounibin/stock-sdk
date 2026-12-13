const { StockSDK } = require('stock-sdk')
const dayjs = require('dayjs')

module.exports = async function (code, dateStr = dayjs().format('YYYYMMDD')) {
  const sdk = new StockSDK()

  // 直接获取日线及 MACD 指标（默认参数 12, 26, 9）
  const res = await sdk.kline.withIndicators(code, {
    period: 'daily',
    indicators: {
      macd: {} // 也可传入自定义参数，如 { fast: 12, slow: 26, signal: 9 }
    }
  })

  const date = dayjs(dateStr).format('YYYY-MM-DD')
  const { macd } = res.find((item) => item.date === date) || {}
  return macd
}

if (require.main === module) {
  module.exports('605090', '20261211').then((res) => {
    console.log(res)
  })
}
