export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

export function setOwn(target, key, value) {
  Object.defineProperty(target, key, {
    value, writable: true, enumerable: true, configurable: true,
  })
}

export function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson)
  if (isPlainObject(value)) {
    const result = {}
    for (const key of Object.keys(value)) setOwn(result, key, cloneJson(value[key]))
    return result
  }
  return value
}
