const { Pool } = require('pg')

const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     process.env.DB_PORT     || 5432,
  database: process.env.DB_NAME     || 'taskapp',
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD || 'devpassword',
  max:      10,                 // max connections in pool
  idleTimeoutMillis: 30000,    // close idle connections after 30s
  connectionTimeoutMillis: 2000 // fail fast if DB unreachable
})

// Test connection on startup
pool.connect((err, client, release) => {
  if (err) {
    console.error('Database connection failed:', err.message)
    process.exit(1)          // crash loud — never silently fail
  }
  console.log('Database connected')
  release()
})

module.exports = pool
