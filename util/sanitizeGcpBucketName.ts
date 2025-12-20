export function sanitizeGcpBucketName(inp: string) {
  inp = inp.toLowerCase()
  // Only contain lowercase letters, numbers, dashes (-), underscores (_)
  // Names must begin and end with a number or letter.
  return inp
    .replace(/[^a-z0-9\-_]/g, '')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[^a-z0-9]+$/, '')
}
