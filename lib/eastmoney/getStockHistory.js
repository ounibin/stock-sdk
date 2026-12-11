/**
 * 获取股票历史日K线
 * @param {string} code 股票代码，例如 000001
 * @param {string} start 开始日期，例如 20260101
 * @param {string} end 结束日期，例如 20261207
 * @param {number} fqt 复权类型：0不复权、1前复权、2后复权
 */
module.exports = async (code, start, end, fqt = 0) => {
  const market = code.startsWith('6') ? 1 : 0
  const secid = `${market}.${code}`

  const { data } = await emFetch.get(KLINE_URL, {
    timeout: 15000,
    params: {
      secid,
      fields1: 'f1,f2,f3,f4,f5,f6',
      fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
      klt: 101,
      fqt,
      beg: start,
      end,
      lmt: 10000
    }
  })

  const klines = data?.data?.klines || []

  return klines.map((item) => {
    const [date, open, close, high, low, volume, amount, amplitude, changePercent, changeAmount, turnover] = item.split(',')

    return {
      code,
      date,
      open: Number(open),
      close: Number(close),
      high: Number(high),
      low: Number(low),
      volume: Number(volume),
      amount: Number(amount),
      amplitude: Number(amplitude),
      changePercent: Number(changePercent),
      changeAmount: Number(changeAmount),
      turnover: Number(turnover)
    }
  })
}
