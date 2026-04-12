'use strict'

const express    = require('express')
const morgan     = require('morgan')
const promClient = require('prom-client')
const pool       = require('./db')

const app  = express()
const PORT = process.env.PORT || 3000

app.use(express.json())

// ── Structured logging (Topic 8 — observability) ─────────
// JSON logs are queryable in Loki/CloudWatch — never plain text in prod
morgan.token('body', req => JSON.stringify(req.body))
app.use(morgan((tokens, req, res) => JSON.stringify({
  timestamp:  new Date().toISOString(),
  method:     tokens.method(req, res),
  url:        tokens.url(req, res),
  status:     parseInt(tokens.status(req, res)),
  latency_ms: parseFloat(tokens['response-time'](req, res)),
  user_agent: tokens['user-agent'](req, res)
})))

// ── Prometheus metrics (Topic 8) ─────────────────────────
const register = new promClient.Registry()
register.setDefaultLabels({ app: 'taskapp' })
promClient.collectDefaultMetrics({ register })   // CPU, memory, event loop

const httpRequestsTotal = new promClient.Counter({
  name:       'http_requests_total',
  help:       'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers:  [register]
})

const httpDurationSeconds = new promClient.Histogram({
  name:       'http_request_duration_seconds',
  help:       'HTTP request duration in seconds',
  labelNames: ['method', 'route'],
  buckets:    [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers:  [register]
})

const taskTotal = new promClient.Gauge({
  name:      'taskapp_tasks_total',
  help:      'Total number of tasks in the database',
  registers: [register]
})

// Middleware: instrument every request automatically
app.use((req, res, next) => {
  const end = httpDurationSeconds.startTimer({
    method: req.method,
    route:  req.path
  })
  res.on('finish', () => {
    httpRequestsTotal.inc({
      method:      req.method,
      route:       req.path,
      status_code: res.statusCode
    })
    end()
  })
  next()
})

// ── Health check (Topic 6 — K8s liveness/readiness probe) ─
app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1')     // verify DB is reachable
    res.json({
      status:    'ok',
      timestamp: new Date().toISOString(),
      uptime:    process.uptime(),
      checks: {
        database: 'ok'
      }
    })
  } catch (err) {
    // Return 503 — Kubernetes will stop routing traffic here
    res.status(503).json({
      status: 'unhealthy',
      checks: { database: 'unreachable' }
    })
  }
})

// ── Metrics endpoint (Topic 8 — Prometheus scrapes this) ──
app.get('/metrics', async (req, res) => {
  try {
    // Keep task count gauge fresh
    const { rows } = await pool.query('SELECT COUNT(*) FROM tasks')
    taskTotal.set(parseInt(rows[0].count))

    res.set('Content-Type', register.contentType)
    res.end(await register.metrics())
  } catch (err) {
    res.status(500).end()
  }
})

// ── Tasks CRUD ────────────────────────────────────────────

// GET /tasks — list all tasks, newest first
app.get('/tasks', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, title, done, created_at FROM tasks ORDER BY created_at DESC'
    )
    res.json({ data: rows, count: rows.length })
  } catch (err) {
    console.error('GET /tasks error:', err.message)
    res.status(500).json({ error: 'Failed to fetch tasks' })
  }
})

// GET /tasks/:id — get one task
app.get('/tasks/:id', async (req, res) => {
  const id = parseInt(req.params.id)
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid ID' })

  try {
    const { rows } = await pool.query(
      'SELECT id, title, done, created_at FROM tasks WHERE id = $1',
      [id]           // $1 parameterised — prevents SQL injection (Topic 9)
    )
    if (rows.length === 0) return res.status(404).json({ error: 'Task not found' })
    res.json({ data: rows[0] })
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch task' })
  }
})

// POST /tasks — create a task
app.post('/tasks', async (req, res) => {
  const { title } = req.body

  if (!title || typeof title !== 'string' || title.trim() === '') {
    return res.status(400).json({ error: 'title is required and must be a non-empty string' })
  }

  try {
    const { rows } = await pool.query(
      'INSERT INTO tasks (title) VALUES ($1) RETURNING id, title, done, created_at',
      [title.trim()]
    )
    res.status(201).json({ data: rows[0] })
  } catch (err) {
    res.status(500).json({ error: 'Failed to create task' })
  }
})

// PATCH /tasks/:id — mark done or update title
app.patch('/tasks/:id', async (req, res) => {
  const id = parseInt(req.params.id)
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid ID' })

  const { done, title } = req.body

  try {
    const { rows } = await pool.query(
      `UPDATE tasks
         SET done       = COALESCE($1, done),
             title      = COALESCE($2, title),
             updated_at = NOW()
       WHERE id = $3
       RETURNING id, title, done, created_at, updated_at`,
      [done ?? null, title?.trim() ?? null, id]
    )
    if (rows.length === 0) return res.status(404).json({ error: 'Task not found' })
    res.json({ data: rows[0] })
  } catch (err) {
    res.status(500).json({ error: 'Failed to update task' })
  }
})

// DELETE /tasks/:id
app.delete('/tasks/:id', async (req, res) => {
  const id = parseInt(req.params.id)
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid ID' })

  try {
    const { rowCount } = await pool.query('DELETE FROM tasks WHERE id = $1', [id])
    if (rowCount === 0) return res.status(404).json({ error: 'Task not found' })
    res.status(204).send()
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete task' })
  }
})

// ── 404 handler ───────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} not found` })
})

// ── Error handler ────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err)
  res.status(500).json({ error: 'Internal server error' })
})

// ── Graceful shutdown (Topic 1 — Linux signals) ──────────
// K8s sends SIGTERM before killing a pod — drain in-flight requests
const server = app.listen(PORT, () => {
  console.log(JSON.stringify({
    event:     'server_started',
    port:      PORT,
    timestamp: new Date().toISOString()
  }))
})

process.on('SIGTERM', () => {
  console.log('SIGTERM received — shutting down gracefully')
  server.close(async () => {
    await pool.end()           // release all DB connections cleanly
    console.log('Server closed')
    process.exit(0)
  })
})

process.on('SIGINT', () => process.emit('SIGTERM'))

module.exports = app
