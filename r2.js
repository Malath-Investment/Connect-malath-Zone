// Runtime binding is installed once by the Cloudflare entry point. No credentials
// or R2 URLs are sent to the browser. Node/Vercel continue using their own store.
let binding
export const r2Mode = process.env.STORAGE_BACKEND === 'r2'
export function bindR2(bucket) { binding = bucket }
export function bucket() {
  if (!binding) throw Error('R2 binding missing')
  return binding
}
export function objectPath(key) {
  if (!/^(?:campaign|preview)\/[a-zA-Z0-9_./-]+$/.test(key) || key.includes('..')) throw Error('Invalid storage path')
  return key
}
export async function getJSON(key) {
  const item = await bucket().get(objectPath(key))
  return item ? {data: await item.json(), etag: item.etag} : {}
}
export async function putJSON(key, data, condition) {
  const item = await bucket().put(objectPath(key), JSON.stringify(data), {
    httpMetadata: {contentType: 'application/json'},
    ...(condition ? {onlyIf: condition} : {})
  })
  if (!item) throw Error('conflict')
  return item
}
export async function listKeys(prefix) {
  const names = []
  let cursor
  do {
    const page = await bucket().list({prefix: objectPath(prefix), cursor, limit: 1000})
    names.push(...page.objects.map(item => item.key))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return names
}

// Normalize single HTTP ranges so media continues to seek correctly.
export function byteRange(value, size) {
  if (!value) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!match || (!match[1] && !match[2]) || !size) throw Error('range')
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || offset < 0 || offset > end || offset >= size) throw Error('range')
  return {offset, length: end - offset + 1}
}
