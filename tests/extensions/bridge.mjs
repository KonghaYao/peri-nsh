// The only stub is Mini history. Use a real bridge, empty isolated workspace,
// pairing and the previously packaged site. Never echo credentials to logs.
import { startBridge } from '../../bridge/server.mjs'

if (process.stdout.isTTY) throw Error('Start this fixture through a private pipe')
const bridge = await startBridge({
  port: Number(process.argv[2] ?? 0),
  cwd: process.env.HOME,
  transport: { async list() { return { sessions: [] } }, async close() {} },
})
process.stdout.write(JSON.stringify({
  url: bridge.launchUrl, code: bridge.pairingCode,
}) + '\n')
process.once('SIGTERM', () => void bridge.close())
