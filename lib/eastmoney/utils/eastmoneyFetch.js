/**
 * 基于原生 fetch 封装的东方财富专用请求调度工具（axios 风格）
 *
 * 特性：
 * 1. 全局串行队列：所有请求严格排队，同一时刻最多只有 1 个在途请求，严禁并发
 * 2. 最小间隔：相邻两次东财请求强制间隔 ≥ 1.5s（以上一次请求结束时刻起算，
 *    即使某次请求卡到超时，下一次也会在其结束后再等 1.5s）
 * 3. 超时控制：基于 AbortController，默认 10s
 * 4. axios 风格 API：emFetch.get / post / put / patch / delete，
 *    params 自动拼接 query，返回 { data, status, statusText, headers, config }，
 *    非 2xx 默认抛错（错误对象带 response / config / code），可用 validateStatus 覆盖
 */

const dns = require('dns')

// push2.eastmoney.com 的 DNS 别名指向 push2ipv6.trafficmanager.cn，
// 部分 Windows 机器 IPv6 链路不通会导致 fetch 直接失败（UND_ERR_SOCKET），这里强制 IPv4 优先
dns.setDefaultResultOrder('ipv4first')

const DEFAULT_TIMEOUT = 10000
const MIN_INTERVAL = 1500 // 相邻两次请求的最小间隔（毫秒）

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://quote.eastmoney.com/',
  Accept: 'application/json, text/plain, */*'
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---- 全局调度状态：串行队列 + 上一次请求结束时刻 ----
let queue = Promise.resolve()
let lastRequestEndTime = 0

/**
 * 将 params 拼接到 URL 上，忽略 undefined / null
 */
function buildURL(url, params) {
  if (!params) return url
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item !== undefined && item !== null) search.append(key, item)
      })
    } else {
      search.append(key, value)
    }
  }
  const qs = search.toString()
  if (!qs) return url
  return url + (url.includes('?') ? '&' : '?') + qs
}

/**
 * 组装请求头与请求体：普通对象/数组自动 JSON 序列化，
 * 字符串 / URLSearchParams / FormData / Buffer 原样透传
 */
function buildBodyAndHeaders(data, headers) {
  const finalHeaders = { ...DEFAULT_HEADERS, ...headers }
  if (data === undefined || data === null) {
    return { body: undefined, headers: finalHeaders }
  }

  let body
  if (
    typeof data === 'string' ||
    data instanceof URLSearchParams ||
    data instanceof FormData ||
    data instanceof ArrayBuffer ||
    Buffer.isBuffer(data)
  ) {
    body = data
  } else {
    body = JSON.stringify(data)
    const hasContentType = Object.keys(finalHeaders).some((key) =>
      key.toLowerCase() === 'content-type'
    )
    if (!hasContentType) {
      finalHeaders['Content-Type'] = 'application/json;charset=utf-8'
    }
  }

  return { body, headers: finalHeaders }
}

/**
 * 构造 axios 风格的错误对象
 */
function createError(message, config, code, response) {
  const error = new Error(message)
  error.config = config
  error.code = code
  if (response) error.response = response
  error.isEastmoneyFetchError = true
  return error
}

/**
 * 实际执行一次请求（调用前已由队列保证串行）
 */
async function doRequest(config) {
  const {
    url,
    method = 'get',
    params,
    data,
    headers = {},
    timeout = DEFAULT_TIMEOUT,
    responseType = 'json', // 'json' | 'text' | 'arrayBuffer'
    validateStatus = (status) => status >= 200 && status < 300
  } = config

  if (typeof url !== 'string' || !url) {
    throw createError('url 必须为非空字符串', config, 'ERR_INVALID_CONFIG')
  }

  // 1. 排队已保证同时只有 1 个在途请求，这里再保证与上一次请求结束间隔 ≥ MIN_INTERVAL
  const waitTime = MIN_INTERVAL - (Date.now() - lastRequestEndTime)
  if (waitTime > 0) {
    await sleep(waitTime)
  }

  // 2. 超时控制
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const { body, headers: finalHeaders } = buildBodyAndHeaders(data, headers)

  try {
    const res = await fetch(buildURL(url, params), {
      method: method.toUpperCase(),
      headers: finalHeaders,
      body,
      signal: controller.signal
    })

    // 3. 组装 axios 风格的响应对象
    let resData
    if (responseType === 'arrayBuffer') {
      resData = await res.arrayBuffer()
    } else {
      const raw = await res.text()
      if (responseType === 'text') {
        resData = raw
      } else {
        // 东财个别接口偶发返回非 JSON（如 jsonp），解析失败时退回原始文本
        try {
          resData = JSON.parse(raw)
        } catch {
          resData = raw
        }
      }
    }

    const response = {
      data: resData,
      status: res.status,
      statusText: res.statusText,
      headers: Object.fromEntries(res.headers.entries()),
      config
    }

    if (!validateStatus(res.status)) {
      throw createError(
        `Request failed with status code ${res.status}`,
        config,
        'ERR_BAD_RESPONSE',
        response
      )
    }

    return response
  } catch (error) {
    if (error.isEastmoneyFetchError) throw error

    if (error.name === 'AbortError') {
      throw createError(`timeout of ${timeout}ms exceeded`, config, 'ECONNABORTED')
    }
    throw createError(error.message, config, 'ERR_NETWORK')
  } finally {
    clearTimeout(timer)
    // 无论成败都记录结束时刻，下一次请求据此等待 ≥ 1.5s
    lastRequestEndTime = Date.now()
  }
}

/**
 * 所有请求统一入队：串行执行，前一个任务结束（成功或失败）后才开始下一个
 */
function dispatch(config) {
  const task = queue.then(() => doRequest(config))
  // 吞掉错误，避免某次失败导致队列断裂、后续任务永远不执行
  queue = task.then(
    () => {},
    () => {}
  )
  return task
}

/**
 * emFetch(url, config) 或 emFetch({ url, ...config })
 * 返回 Promise<{ data, status, statusText, headers, config }>
 */
function emFetch(urlOrConfig, config = {}) {
  const merged =
    typeof urlOrConfig === 'string' ? { ...config, url: urlOrConfig } : { ...urlOrConfig }
  return dispatch(merged)
}

emFetch.request = (config) => emFetch(config)

emFetch.get = (url, config = {}) => emFetch(url, { ...config, method: 'get' })
emFetch.delete = (url, config = {}) => emFetch(url, { ...config, method: 'delete' })
emFetch.head = (url, config = {}) => emFetch(url, { ...config, method: 'head' })

emFetch.post = (url, data, config = {}) => emFetch(url, { ...config, data, method: 'post' })
emFetch.put = (url, data, config = {}) => emFetch(url, { ...config, data, method: 'put' })
emFetch.patch = (url, data, config = {}) => emFetch(url, { ...config, data, method: 'patch' })

module.exports = emFetch

if (require.main === module) {
  // 简单自测：同时发起 3 个请求，实际按队列串行 + 间隔执行
  const url = 'https://push2.eastmoney.com/api/qt/clist/get'
  const params = {
    pn: 1,
    pz: 5,
    po: 1,
    np: 1,
    fid: 'f12',
    fs: 'm:1+t:2',
    fields: 'f12,f14',
    fltt: 2,
    invt: 2
  }
  const t0 = Date.now()
  const log = (index) => (res) => {
    console.log(
      `#${index + 1}`,
      `+${((Date.now() - t0) / 1000).toFixed(2)}s`,
      res.status,
      JSON.stringify(res.data?.data?.diff || [])
    )
    return res
  }
  Promise.all([
    emFetch.get(url, { params }).then(log(0)),
    emFetch.get(url, { params: { ...params, pn: 2 } }).then(log(1)),
    emFetch.get(url, { params: { ...params, pn: 3 } }).then(log(2))
  ])
}
