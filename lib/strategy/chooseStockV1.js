const dayjs = require('dayjs')
const path = require('path')
const fs = require('fs')
const getAllQuotes = require('../getter/getAllQuotes.js')
const translateListToString = require('../utils/translateListToString.js')
const filterRedCrossStar = require('../filter/filterRedCrossStar.js')
const filterCommon = require('../filter/filterCommon.js')
const getPreviousTradingDay = require('../getter/getPreviousTradingDay')
const getOpenDate = require('../getter/getOpenDate.js')
const getMACD = require('../getter/getMACD.js')

function isLongLowerShadow(item) {
  const LINE_RANGE = 2
  // green
  let lineDownH = Math.abs(item.low - item.trade)
  let lineUpH = Math.abs(item.high - item.open)
  const divH = Math.abs(item.open - item.trade)

  // red
  if (item.trade > item.open) {
    lineDownH = Math.abs(item.low - item.open)
    lineUpH = Math.abs(item.high - item.trade)
  }
  return lineDownH > LINE_RANGE * lineUpH && lineDownH > LINE_RANGE * divH
}

module.exports = async function main(day1) {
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
      console.log(day1, 'use cache')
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
      console.log(lastDay, 'use cache')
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

    list = list.filter((item) => isLongLowerShadow(item))
    console.log('长下影反转', list.length)

    const list1 = []
    list.forEach((item, index) => {
      const item_last = lastList.find((n) => n.code === item.code)
      if (!item_last) return
      const last_green = item_last && item_last.open > item_last.close
      const fangliang = item.volume > item_last.volume * 1
      const dijia = item_last.trade > item_last.close ? item.open < item_last.open : item.open < item_last.close
      const last_long_lowerr_shadow = isLongLowerShadow(item_last)
      if (dijia && last_long_lowerr_shadow) {
        list1.push(item)
      }
    })

    let list2 = []
    for (const item of list1) {
      const { macd, dif, dea } = await getMACD(item, day1)
      if (!macd) continue
      if (macd < 0) {
        list2.push({
          ...item,
          ...macd
        })
      }
    }

    // 保存结果到本地文件
    console.log('save to json file')
    fs.writeFileSync(path.join(__dirname, `ResData/长下影反转${day1}.json`), translateListToString(list2))
  } catch (err) {
    console.log('分析出错err=', err)
  }
}

if (require.main === module) {
  module.exports('20261211').then((res) => {
    // console.log(JSON.stringify(res, null, 2))
  })
}
