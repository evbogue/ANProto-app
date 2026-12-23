// Black-on-white QR with a four-module quiet zone, shared by both renderers.
export function qrGeometry(qrcode, link) {
  const code = qrcode(0, 'M')
  code.addData(link, 'Byte')
  code.make()
  const count = code.getModuleCount()
  let path = ''
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (code.isDark(row, col)) path += `M${col + 4} ${row + 4}h1v1h-1z`
    }
  }
  return { size: count + 8, path }
}
