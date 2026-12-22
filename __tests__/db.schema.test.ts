// Database Schema Tests for PocketCode
// Tests the Drizzle ORM schema definitions and operations

import { describe, it, expect } from 'vitest'
import { db } from '../src/db'
import { eq } from 'drizzle-orm'

// Test that the database connection works
describe('PocketCode Database', () => {
  it('should connect to the database', async () => {
    // Basic connection test
    const result = await db.execute(sql`SELECT 1`)
    expect(result.rows).toBeDefined()
  })

  it('should have required tables', async () => {
    // Check that essential tables exist
    const tables = await db.execute(sql`SHOW TABLES`)
    const tableNames = result.rows.map((r: any) => r.tables as string)
    expect(tableNames).toContain('users')
    expect(tableNames).toContain('providers')
    expect(tableNames).toContain('sessions')
  })
})