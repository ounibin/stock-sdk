const dayjs = require('dayjs')
const path = require('path')
const fs = require('fs')
const getAllQuotesRealTime = require('../getter/getAllQuotesRealTime.js')
const translateListToString = require('../utils/translateListToString.js')
const filterRedCrossStar = require('../filter/filterRedCrossStar.js')
const filterCommon = require('../filter/filterCommon.js')
const getPreviousTradingDay = require('../getter/getPreviousTradingDay.js')
const { sleep } = require('../utils/sleep.js')
const STOCK_SNAPSHOT = require('../getter/STOCK_SNAPSHOT.json')
const getMACD = require('../sina/getMACD.js')

/**
 * 根据行业名称（支持正则表达式）筛选股票数据
 * @param {string} industry - 行业名称或正则匹配模式，例如 '银行'、'银行|保险'
 * @returns {Array} 匹配该行业的股票对象数组
 */
function findStocksByIndustry(industry) {
  return STOCK_SNAPSHOT.filter((item) => {
    const re = new RegExp(industry)
    return re.test(item.industry)
  })
}

module.exports = async function main(industry = '', day1 = dayjs().format('YYYYMMDD')) {
  const lastDay = await getPreviousTradingDay(day1)
  console.log(`指定开盘日====`, day1, `上个开盘日====`, lastDay)
  try {
    let list = await getAllQuotesRealTime(day1)

    // 获取上个开盘日的行情数据
    let lastList = []
    try {
      lastList = (await require(`./data/${lastDay}.json`)) || []
      console.log(lastDay, '存在本地数据，正在使用本地行情数据...')
    } catch (error) {
      console.warn(`获取上个开盘日数据(${lastDay})出错:`, error)
      console.log(lastDay, '没有本地数据，正在获取历史行情数据...')
      lastList = await getAllQuotes(lastDay)
      // 获取后，保存到本地文件
      const filePath = path.join(__dirname, `data/${lastDay}.json`)
      fs.writeFileSync(filePath, JSON.stringify(lastList, null, 2))
    }

    if (day1.length === 0) {
      console.log(`${day1}数据异常`)
      return
    } else if (lastDay.length === 0) {
      console.log(`${lastDay}数据异常`)
      return
    }

    // 排除 科创、北交所、新三板的股
    list = filterCommon(list)

    // 找出某个行业
    const stockListWithIndustry = findStocksByIndustry(industry)
    // 找出市值适中，流通盘50~300亿。兼顾弹性与稳定。
    const okPool = stockListWithIndustry.filter((item) => item.floatMarketValueYi >= 50 && item.floatMarketValueYi < 300)

    console.log(`okPool.length====`, okPool.length)

    const list2 = list.filter((item) => {
      return okPool.some((stockItem) => stockItem.code === item.code)
    })

    fs.writeFileSync(path.join(__dirname, `ResData/${industry}${day1}.json`), JSON.stringify(list2, null, 2))

    console.log(`漏斗====`, list2.length)

    const list3 = []
    for (const element of list2) {
      const res = await getMACD(element.code, day1)

      // {
      //   "code": "603160",
      //   "date": "20261207",
      //   "dif": -0.9142,
      //   "dea": -0.747,
      //   "macd": -0.3344
      // }
      // console.log(res.dif)

      const dis = Math.abs(res.dif - res.dea)

      if (res && res.dif < res.dea && dis > 0.1) {
        list3.push({
          code: element.code,
          score: res.score
        })
      }
      await sleep(500)
    }

    list3.forEach((item) => {
      console.log(item.code)
    })

    // const filePath = path.join(__dirname, `ResData/${day1}-KJ.json`)
    // fs.writeFileSync(filePath, translateListToString(list1))
  } catch (err) {
    console.error('分析出错err=', err)
  }
}

if (require.main === module) {
  module.exports('半导体', '20261208')
}
