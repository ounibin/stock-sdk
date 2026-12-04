// eastmoney-client.js
const axios = require('axios')

const client = axios.create({
  timeout: 10000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    Referer: 'https://quote.eastmoney.com/',
    Accept: 'application/json, text/plain, */*'
  }
})

const MIN_INTERVAL = 1000 // 全局最小请求间隔
const MAX_RETRIES = 2

let lastRequestTime = 0
let queue = Promise.resolve()
let circuitOpenUntil = 0

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function isRateLimitError(error) {
  const status = error.response?.status
  const code = error.code

  return (
    status === 429 ||
    status === 403 ||
    status === 503 ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNABORTED' ||
    code === 'ERR_NETWORK'
  )
}

async function executeRequest(config) {
  // 熔断期间不请求
  if (Date.now() < circuitOpenUntil) {
    throw new Error(`东方财富请求熔断中，剩余 ${Math.ceil((circuitOpenUntil - Date.now()) / 1000)} 秒`)
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    // 全局间隔
    const waitTime = MIN_INTERVAL - (Date.now() - lastRequestTime)

    if (waitTime > 0) {
      await sleep(waitTime)
    }

    lastRequestTime = Date.now()

    try {
      const response = await client.request(config)
      return response.data
    } catch (error) {
      if (!isRateLimitError(error)) {
        throw error
      }

      // 失败后指数退避
      if (attempt < MAX_RETRIES) {
        const delay = 3000 * Math.pow(2, attempt)
        console.warn(`请求失败，第 ${attempt + 1} 次重试，等待 ${delay / 1000} 秒`)

        await sleep(delay)
      }
    }
  }

  // 多次失败后熔断 10 分钟
  circuitOpenUntil = Date.now() + 10 * 60 * 1000

  throw new Error('东方财富接口请求失败，已触发 10 分钟熔断')
}

/**
 * 所有请求统一排队
 */
function request(config) {
  const task = queue.then(() => executeRequest(config))

  // 保证单个任务失败不会导致队列永久中断
  queue = task.catch(() => {})

  return task
}

module.exports = {
  request,
  get: (url, params) =>
    request({
      method: 'GET',
      url,
      params
    })
}
