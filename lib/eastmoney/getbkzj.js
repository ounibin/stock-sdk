const fs = require('fs')
const path = require('path')
const dayjs = require('dayjs')
const emFetch = require('./utils/eastmoneyFetch')

const BKZJ_URL = 'https://data.eastmoney.com/dataapi/bkzj/getbkzj'

module.exports = async function (type = 'HANGYE') {
  const CODE = {
    HANGYE: 'm:90+s:4',
    GAINIAN: 'm:90+t:3',
    DIYU: 'm:90+t:1'
  }
  const { data } = await emFetch.get(BKZJ_URL, {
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

if (require.main === module) {
  const type = 'HANGYE'
  const today = dayjs().format('YYYY-MM-DD')
  module.exports(type).then((res) => {
    console.log(res)
    fs.writeFileSync(path.join(__dirname, `data/${type}_${today}.json`), JSON.stringify(res, null, 2))
  })
}
