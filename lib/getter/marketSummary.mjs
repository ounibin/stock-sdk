import OpenAI from 'openai'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import timezone from 'dayjs/plugin/timezone.js'

dayjs.extend(utc)
dayjs.extend(timezone)

// 1. 初始化 DeepSeek 客户端（兼容 OpenAI SDK）
const client = new OpenAI({
  baseURL: 'https://api.deepseek.com',
  apiKey: process.env.DEEPSEEK_API_KEY // 运行时通过 node --env-file=.env 加载
})

/**
 * 2. 真实数据源函数：获取 A 股核心指数与全市场涨跌分布（以东方财富公开行情接口为例）
 * 实际生产中也可替换为你的 Python AKShare 微服务地址
 */
async function fetchAShareMarketOverview() {
  // 获取上证指数(1.000001)、深证成指(0.399001)、创业板指(0.399006)
  const url = new URL('https://push2.eastmoney.com/api/qt/ulist.np/get')
  url.search = new URLSearchParams({
    fltt: '2',
    secids: '1.000001,0.399001,0.399006',
    fields: 'f2,f3,f6,f12,f14'
  })

  const res = await fetch(url, {
    headers: {
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://quote.eastmoney.com/',
      'User-Agent': 'Mozilla/5.0'
    }
  })
  const raw = await res.text()
  if (!res.ok) {
    throw new Error(`东方财富行情接口请求失败（HTTP ${res.status}）：${raw.slice(0, 200)}`)
  }

  let json
  try {
    json = JSON.parse(raw)
  } catch {
    throw new Error(`东方财富行情接口返回的不是有效 JSON：${raw.slice(0, 200)}`)
  }

  const indices = json?.data?.diff || []
  if (!Array.isArray(indices) || indices.length === 0) {
    throw new Error('东方财富行情接口未返回指数数据')
  }

  return {
    timestamp: dayjs().tz('Asia/Shanghai').format('YYYY-MM-DD HH:mm:ss'),
    indices: indices.map((item) => ({
      code: item.f12,
      name: item.f14,
      price: item.f2,
      changePercent: item.f3, // 涨跌幅 (%)
      turnover: item.f6 // 成交额 (元)
    })),
    // 此处可继续对接涨跌家数统计接口，以下为字段结构示例
    breadth: {
      upCount: 3120,
      downCount: 1980,
      flatCount: 245,
      limitUpCount: 68,
      limitDownCount: 9
    }
  }
}

// 3. 定义供 DeepSeek 调用的 Tool Schema
const tools = [
  {
    type: 'function',
    function: {
      name: 'get_a_share_market_overview',
      description: '获取当前 A 股全市场核心指数表现、成交额及涨跌家数分布情况',
      parameters: {
        type: 'object',
        properties: {}
      }
    }
  }
]

async function getStructuredMarketReport() {
  // 约束输出结构（DeepSeek JSON Mode 要求 Prompt 中必须包含 "json" 字样并给出格式示例）
  const systemPrompt = `你是一个专业的A股数据分析助手。
请先调用工具获取最新的 A 股全市场数据，然后严格按照以下 JSON 格式输出分析结果，不要包含任何 Markdown 代码块标记或额外解释：
{
  "updateTime": "数据更新时间",
  "marketSentiment": "偏强 | 震荡 | 偏弱",
  "totalTurnoverYi": 0,
  "coreIndices": [
    { "name": "指数名称", "price": 0, "changePercent": 0 }
  ],
  "marketBreadth": {
    "up": 0,
    "down": 0,
    "limitUp": 0,
    "limitDown": 0
  },
  "briefSummary": "一句话总结当前盘面核心特征"
}`

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: '请获取今天 A 股全市的数据情况，并以 JSON 格式输出。' }
  ]

  // 第一轮请求：触发模型判断是否需要调用行情工具
  const firstResponse = await client.chat.completions.create({
    model: 'deepseek-flash',
    messages,
    tools,
    tool_choice: 'auto'
  })

  const responseMessage = firstResponse.choices[0].message

  // 如果模型触发了工具调用
  if (responseMessage.tool_calls) {
    messages.push(responseMessage) // 必须将模型的 tool_calls 消息加入上下文

    for (const toolCall of responseMessage.tool_calls) {
      if (toolCall.function.name === 'get_a_share_market_overview') {
        const marketData = await fetchAShareMarketOverview()

        // 将工具执行结果回传给模型
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: JSON.stringify(marketData)
        })
      }
    }

    // 第二轮请求：开启 JSON Mode，强制模型基于真实数据输出结构化 JSON
    const finalResponse = await client.chat.completions.create({
      model: 'deepseek-flash',
      messages,
      response_format: { type: 'json_object' }, // 开启 DeepSeek JSON Output
      temperature: 0.1, // 降低随机性，保证数据结构稳定
      max_tokens: 1024
    })

    const rawJsonText = finalResponse.choices[0].message.content

    // 防御性校验：防止极端情况下返回空白字符
    if (!rawJsonText || !rawJsonText.trim()) {
      throw new Error('DeepSeek JSON Mode 返回内容为空，请检查 Prompt 或重试')
    }

    return JSON.parse(rawJsonText)
  }

  throw new Error('模型未按预期触发行情获取工具')
}

// 4. 运行测试
try {
  const report = await getStructuredMarketReport()
  console.log('结构化输出对象：')
  console.dir(report, { depth: null })
} catch (err) {
  console.error('执行失败：', err.message)
}
