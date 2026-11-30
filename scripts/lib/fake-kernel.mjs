/**
 * Test scaffolding shared by the offline suites that mount the plugin's Host
 * half: a gateway stand-in that answers the listing and the probe pings without
 * touching the real free lane, and a cordis-shaped context that withholds the
 * services a headless composition would not mount.
 *
 * Nothing here imports the plugin, because `src/upstream.js` reads
 * `OUR_FREE_MODEL_BASE` once, at import time: a caller sets the environment
 * variable, then imports `../index.js` dynamically.
 */
import http from 'node:http'

// The offline discipline is "no suite reaches the network", and the plugin
// mounts a keyless free lane. A suite that boots the whole plugin but does not
// pin the base would silently send it live, so an unset variable defaults to a
// closed loopback port. A suite that wants a stand-in sets its own value before
// importing `../index.js` — the same contract the free lane has always had. The
// extension registry gets the same treatment: without a pin, the marketplace
// client would reach for GitHub on every boot.
for (const name of ['OUR_FREE_MODEL_BASE']) {
  if (process.env[name] === undefined) {
    const dead = http.createServer()
    await new Promise(resolve => dead.listen(0, '127.0.0.1', resolve))
    process.env[name] = `http://127.0.0.1:${dead.address().port}`
    await new Promise(resolve => dead.close(resolve))
  }
}
if (process.env.OFM_EXTENSIONS_REGISTRY === undefined) {
  const dead = http.createServer()
  await new Promise(resolve => dead.listen(0, '127.0.0.1', resolve))
  process.env.OFM_EXTENSIONS_REGISTRY = `http://127.0.0.1:${dead.address().port}/registry.json`
  await new Promise(resolve => dead.close(resolve))
}

/**
 * One healthy SSE body, in the Chat Completions shape every stub model speaks.
 *
 * Usage rides the top level of the final chunk, which is where a real gateway
 * puts it (`stream_options.include_usage`) — `feedChat` reads it from there and
 * nowhere else.
 */
export function chatFrames(text = 'ok') {
  return [
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7 } })}\n\n`,
    'data: [DONE]\n\n',
  ].join('')
}

/**
 * Start the stand-in gateway.
 *
 * @param {object} options
 * @param {string[]} options.listing - model ids `GET /inference/v1/models` names
 * @param {(id: string, body: object, api: object) => {status?: number, body?: string, socket?: boolean, contentType?: string}} options.answer
 *   what one `POST` to the model's endpoint looks like; `api.refuseAll` etc. are
 *   readable from the returned object so a test can flip verdicts between rounds
 */
export async function stubUpstream({ listing = [], answer = () => ({ body: chatFrames() }) }) {
  const requests = []
  const api = { refuseAll: false }
  /** The listing the stub names, mutable so a test can make upstream add one. */
  let rows = listing.map(id => ({ id }))
  api.setListing = ids => { rows = ids.map(id => ({ id })) }
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', row => chunks.push(row))
    req.on('end', async () => {
      const url = String(req.url ?? '')
      if (req.method === 'GET' && url === '/inference/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: rows }))
        return
      }
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { /* a malformed body is a scripted failure */ }
      requests.push({ path: url, body })
      const verdict = api.refuseAll ? { status: 400, body: JSON.stringify({ error: { message: 'Model is unavailable.' } }) } : answer(body.model, body, api)
      if (verdict.socket === true) {
        // No answer at all: the transport dies before a status line. The probe
        // must read this as "nothing learned", not as a refused model.
        req.destroy()
        res.destroy()
        return
      }
      const status = verdict.status ?? 200
      const contentType = verdict.contentType ?? (status === 200 ? 'text/event-stream; charset=utf-8' : 'application/json')
      const send = () => {
        res.writeHead(status, { 'content-type': contentType })
        if (verdict.pieces !== undefined) {
          // Deliver in pieces so a test can split a frame across chunk boundaries.
          for (const piece of verdict.pieces) res.write(piece)
          res.end()
          return
        }
        res.end(verdict.body)
      }
      // A held answer keeps one probe round in flight, which is what lets a test
      // look at the state between "the listing named it" and "the probe knows".
      // `wait` is the stronger form: the test holds the door open itself and
      // releases it when it is done looking, so no wall-clock race is involved.
      if (verdict.wait !== undefined) await verdict.wait
      if (verdict.holdMs !== undefined) {
        // Headers now, then the pieces it was given, then silence. A script that
        // asked for both was held to one of them — the pieces were dropped on the
        // floor, so "the answer arrived and then the connection stalled" could
        // only ever be tested as "nothing arrived at all".
        res.writeHead(status, { 'content-type': contentType })
        res.flushHeaders?.()
        for (const piece of verdict.pieces ?? []) res.write(piece)
        setTimeout(() => res.end(), verdict.holdMs).unref?.()
        return
      }
      if (verdict.delayMs === undefined) send()
      else setTimeout(send, verdict.delayMs).unref?.()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    requests,
    api,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

/**
 * A port nobody is holding, for a test that has to name one before the plugin
 * boots. A literal in a suite is a claim that no other process on the machine
 * wants it, which two suites running side by side — or one leftover listener from
 * an earlier run — promptly disprove: the plugin's bind failed, its error was
 * caught by design, and the suite then fetched a port someone else owned.
 */
export async function freePort() {
  const probe = http.createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  return port
}

/** Wait until `check()` says so, or give up and report the failure text. */
export async function until(check, { timeoutMs = 20000, intervalMs = 25, what = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    // A probe that throws is not a satisfied condition; it is usually state the
    // plugin has not written yet (a file appears on the first flush).
    try {
      if (await check() === true) return true
    } catch { /* not yet */ }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(`timed out waiting for ${what}`)
}
