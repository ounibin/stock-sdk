const axios = require('axios')
const fs = require('fs')
const path = require('path')
const dayjs = require('dayjs')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

class Sina {
  constructor() {
    this.client = new Sina()
  }
  /**
   * 分页获取全部A股实时行情数据
   * 从新浪财经接口按每页100条拉取，直到某页数据不足100条时停止
   * @returns {Promise<Array>} 股票行情数组，包含价格、成交量、PE、市值等字段
   */
  static async getAllQuotesRealTime() {
    // 当前请求页码，从第1页开始
    let pageIndex = 1
    // 收集所有页面数据的结果数组
    let res = []

    // 无限循环，直到某页返回数据不足100条才跳出
    while (true) {
      console.log(`获取股票列表第 ${pageIndex} 页`)
      // 新浪财经行情接口地址，返回指定节点下的股票列表
      const url = `http://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData`
      // 请求参数：num=每页条数，sort=排序字段，node=板块（hs_a=沪深A股），page=当前页码
      const params = {
        num: 100,
        sort: 'symbol',
        asc: 1,
        node: 'hs_a',
        symbol: '',
        _s_r_a: 'page',
        page: pageIndex
      }
      const { data } = await axios.get(url, { params })

      // 接口返回的是数组时才进行数据转换
      if (Array.isArray(data)) {
        // 将原始字段映射为统一的字段名和数据类型
        const setionList = data.map((item) => {
          const {
            symbol, // 股票代码（带前缀，如 sh600519）
            code, // 纯数字股票代码
            name, // 股票名称
            trade, // 最新成交价
            pricechange, // 涨跌额
            changepercent, // 涨跌幅（%）
            buy, // 买入价
            sell, // 卖出价
            settlement, // 昨收价
            open, // 开盘价
            high, // 最高价
            low, // 最低价
            volume, // 成交量（手）
            amount, // 成交金额
            ticktime, // 数据时间戳
            per, // 市盈率（PE）
            pb, // 市净率（PB）
            mktcap, // 总市值
            nmc, // 流通市值
            turnoverratio // 换手率（%）
          } = item
          return {
            symbol,
            code,
            name,
            trade: Number(trade),
            close: Number(trade), // 收盘价，等于最新价
            pricechange,
            changePercent: changepercent, // 字段名转为驼峰式
            buy: Number(buy),
            sell: Number(sell),
            settlement: Number(settlement),
            open: Number(open),
            high: Number(high),
            low: Number(low),
            volume: volume / 100, // 新浪返回的是股数，转换为手（/100）
            amount: amount, // 原始成交金额
            amountYi: Number((amount / 100000000).toFixed(2)), // 成交金额（亿元）
            ticktime,
            per,
            pb,
            mktcap,
            nmc,
            turnoverratio
          }
        })
        // 将当前页数据拼接到总结果中
        res = res.concat(setionList)
      }

      // 当某页返回数据不足100条，说明已到最后一页，结束循环
      if (data.length < 100) {
        break
      } else {
        pageIndex++
      }

      // 每次请求间隔500ms，避免请求过快被接口限流
      await sleep(500)
    }
    console.log(`收集到${res.length}条行情数据`)
    return res
  }
}

module.exports = Sina

if (require.main === module) {
  Sina.getAllQuotesRealTime().then((res) => {
    // console.log(res)
    const filePath = path.join(__dirname, `data/${dayjs().format('YYYY-MM-DD')}.json`)
    fs.writeFileSync(filePath, JSON.stringify(res, null, 2))
  })
}
