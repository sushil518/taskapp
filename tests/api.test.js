// Simple integration test — no test framework needed for day 1
const http = require('http')

const BASE = 'http://localhost:3000'

async function get(path) {
  return new Promise((resolve, reject) => {
    http.get(BASE + path, res => {
      let body = ''
      res.on('data', d => body += d)
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }))
    }).on('error', reject)
  })
}

async function post(path, data) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(data)
    const req = http.request(BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let b = ''
      res.on('data', d => b += d)
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) }))
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

async function runTests() {
  let passed = 0, failed = 0

  function assert(name, condition, detail = '') {
    if (condition) {
      console.log(`  ✓ ${name}`)
      passed++
    } else {
      console.log(`  ✗ ${name}${detail ? ': ' + detail : ''}`)
      failed++
    }
  }

  console.log('\nRunning API tests...\n')

  // Health check
  console.log('Health endpoint')
  const health = await get('/health')
  assert('returns 200',      health.status === 200)
  assert('status is ok',     health.body.status === 'ok')
  assert('has database check', health.body.checks?.database === 'ok')

  // Create a task
  console.log('\nPOST /tasks')
  const created = await post('/tasks', { title: 'Test task from CI' })
  assert('returns 201',      created.status === 201)
  assert('has id',           typeof created.body.data?.id === 'number')
  assert('title matches',    created.body.data?.title === 'Test task from CI')
  assert('done is false',    created.body.data?.done === false)

  // List tasks
  console.log('\nGET /tasks')
  const list = await get('/tasks')
  assert('returns 200',      list.status === 200)
  assert('has data array',   Array.isArray(list.body.data))
  assert('count is correct', list.body.count >= 1)

  // Validation
  console.log('\nValidation')
  const noTitle = await post('/tasks', {})
  assert('rejects empty body with 400', noTitle.status === 400)
  assert('has error message', typeof noTitle.body.error === 'string')

  // 404
  console.log('\n404 handling')
  const missing = await get('/tasks/999999')
  assert('unknown task returns 404', missing.status === 404)

  // Summary
  console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`)
  process.exit(failed > 0 ? 1 : 0)
}

runTests().catch(err => {
  console.error('Test runner error:', err.message)
  process.exit(1)
})
