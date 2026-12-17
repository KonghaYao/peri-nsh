export function isLoopbackHost(hostname) {
  const host = String(hostname).toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1') return true
  if (!/^127(?:\.\d{1,3}){3}$/.test(host)) return false
  return host.split('.').every((part) => Number(part) <= 255)
}

export function hasUnsafeUrlParts(url, raw) {
  return url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' ||
    raw.includes('?') || raw.includes('#')
}

export function hasForbiddenV01Path(pathname) {
  for (const part of String(pathname || '').split('/')) {
    if (!part) continue
    let decoded = part
    try {
      decoded = decodeURIComponent(part)
    } catch {
      // Keep the raw segment for comparison.
    }
    if (decoded.toLowerCase() === 'v0.1') return true
  }
  return false
}
