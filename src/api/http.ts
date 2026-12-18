import axios from 'axios'

const http = axios.create({
  baseURL: '/api',
  timeout: 12000
})

http.interceptors.response.use(
  (response) => {
    const payload = response.data
    if (payload && typeof payload === 'object' && 'code' in payload) {
      if (payload.code !== 0) {
        return Promise.reject(new Error(payload.message || '请求失败'))
      }
      return payload.data
    }
    return payload
  },
  (error) => {
    return Promise.reject(new Error(error?.message || '网络异常'))
  }
)

async function get<T>(url: string, params?: Record<string, unknown>, timeout?: number): Promise<T> {
  return http.get(url, { params, timeout }) as unknown as Promise<T>
}

async function post<T>(url: string, data?: unknown, timeout?: number): Promise<T> {
  return http.post(url, data, { timeout }) as unknown as Promise<T>
}

/** 直接发二进制（录音文件），不做 JSON 序列化 */
async function postRaw<T>(url: string, body: Blob, timeout?: number): Promise<T> {
  return http.post(url, body, {
    headers: { 'Content-Type': body.type || 'application/octet-stream' },
    timeout,
    transformRequest: [(data) => data]
  }) as unknown as Promise<T>
}

export { get, post, postRaw }
