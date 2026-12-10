const axios = require('axios')
const fs = require('fs')
const path = require('path')
const dayjs = require('dayjs')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const BKZJ_URL = 'https://data.eastmoney.com/dataapi/bkzj/getbkzj'
const KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'

class Eastmoney {
  constructor() {
    this.client = new Eastmoney()
  }

  static async getAllQuotesRealTime() {
    let pageIndex = 1
    let total = 0
    let stocks = []

    // 无限循环，直到某页返回数据不足100条才跳出
    while (true) {
      console.log(`获取股票列表第 ${pageIndex} 页`)
      const url = 'https://push2.eastmoney.com/api/qt/clist/get'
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
      const fields = 'f2,f3,f4,f5,f6,f7,f8,f9,f10,f12,f14,f15,f16,f17,f18,f20,f21,f23,f26'
      const pageSize = 100
      const params = {
        pn: pageIndex,
        pz: pageSize, // 每页返回 100 条数据
        po: 1,
        np: 1,
        fid: 'f12',
        fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048',
        fields,
        fltt: 2,
        invt: 2
      }
      const { data } = await axios.get(url, { params })
      const diff = data?.diff || []

      if (pageIndex === 1) {
        total = data?.total || 0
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

      pageIndex++
      await sleep(500)
    }
    console.log(`收集到${stocks.length}条行情数据`)
    return stocks
  }

  /**
   * 获取股票历史日K线
   * @param {string} code 股票代码，例如 000001
   * @param {string} start 开始日期，例如 20260101
   * @param {string} end 结束日期，例如 20261207
   * @param {number} fqt 复权类型：0不复权、1前复权、2后复权
   */
  static async getStockHistory(code, start, end, fqt = 0) {
    const market = code.startsWith('6') ? 1 : 0
    const secid = `${market}.${code}`

    const { data } = await axios.get(KLINE_URL, {
      timeout: 15000,
      headers: {
        //   Referer: 'https://quote.eastmoney.com/',
        //   'User-Agent': 'Mozilla/5.0'
      },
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

  static async getbkzj(type = 'HANGYE') {
    const CODE = {
      HANGYE: 'm:90+s:4',
      GAINIAN: 'm:90+t:3',
      DIYU: 'm:90+t:1'
    }
    const { data } = await axios.get(BKZJ_URL, {
      params: {
        key: 'f62',
        code: CODE[type]
      }
    })
    const res = (data?.data?.diff || []).map((item) => {
      return {
        code: item.f12,
        name: item.f14,
        netInflow: item.f62,
        netInflowYi: +(item.f62 / 1e8).toFixed(2)
      }
    })
    return res
  }
}

module.exports = Eastmoney

if (require.main === module) {
  Eastmoney.getbkzj('HANGYE').then((res) => {
    console.log(res)
    const filePath = path.join(__dirname, `data/HANGYE-${dayjs().format('YYYY-MM-DD')}.json`)
    fs.writeFileSync(filePath, JSON.stringify(res, null, 2))
  })
}
