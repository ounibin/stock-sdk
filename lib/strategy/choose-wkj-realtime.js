const dayjs = require('dayjs')
const path = require('path')
const fs = require('fs')
const getAllQuotes = require('../getter/getAllQuotes.js')
const translateListToString = require('../utils/translateListToString.js')
const filterRedCrossStar = require('../filter/filterRedCrossStar.js')
const filterCommon = require('../filter/filterCommon.js')
const getPreviousTradingDay = require('../getter/getPreviousTradingDay.js')
const getOpenDate = require('../getter/getOpenDate.js')
const stockSnapshot = require('../getter/stock-snapshot.json')
const isLeader = require('../getter/isLeader.js')

/**
 * 根据行业名称（支持正则表达式）筛选股票数据
 * @param {string} industry - 行业名称或正则匹配模式，例如 '银行'、'银行|保险'
 * @returns {Array} 匹配该行业的股票对象数组
 */
function findStocksByIndustry(industry) {
  return stockSnapshot.filter((item) => {
    const re = new RegExp(industry)
    return re.test(item.industry)
  })
}

module.exports = async function main(industry = '', day1 = dayjs().format('YYYYMMDD')) {
  const now = dayjs()
  const todayStr = now.format('YYYYMMDD')

  if (!day1) {
    console.log('请提供有效的日期参数')
    throw new Error('Invalid date parameter, please provide a valid date string in the format YYYYMMDD.')
  }

  const isOpen = await getOpenDate(day1)
  if (!isOpen) {
    console.warn(day1, `不是开盘日，请提供有效的开盘日参数`)
    return
  } else if (day1 === todayStr && now.hour() < 17) {
    // 如果今天开盘日，则必须在17:00之后才能运行
    console.warn('今天是交易日，请在下午5点后再运行')
    return
  }

  const lastDay = await getPreviousTradingDay(day1)
  console.log(`指定开盘日====`, day1)
  console.log(`上个开盘日====`, lastDay)
  try {
    let list = []
    try {
      list = await require(`./data/${day1}.json`)
      console.log(day1, '存在本地数据，正在使用本地行情数据...')
    } catch (error) {
      console.warn(`获取指定数据(${day1})出错:`, error)
      list = await getAllQuotes(day1)
      // 获取后，保存到本地文件
      const filePath = path.join(__dirname, `data/${day1}.json`)
      fs.writeFileSync(filePath, JSON.stringify(list, null, 2))
    }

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

    const stockListWithIndustry = findStocksByIndustry(industry)
    const okPool = stockListWithIndustry.filter((item) => item.floatMarketValueYi >= 50 && item.floatMarketValueYi < 300)

    const list2 = list.filter((item) => {
      return okPool.some((stockItem) => stockItem.code === item.code)
    })

    console.log(`漏斗====`, list2.length)

    const list3 = []
    for (const element of list2) {
      const res = await isLeader(element.code)
      list3.push({
        code: element.code,
        score: res.score
      })
    }

    list3.sort((a, b) => b.score - a.score)

    // console.log(`list3====`, list3.length)
    list3.forEach((item) => {
      console.log(item.code, 'score: ', item.score)
    })

    // const filePath = path.join(__dirname, `ResData/十字反转${day1}.json`)
    // fs.writeFileSync(filePath, translateListToString(list1))
  } catch (err) {
    console.log('分析出错err=', err)
  }
}

if (require.main === module) {
  module.exports('银行', '20261127')
}
