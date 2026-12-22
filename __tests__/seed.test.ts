// Seed Tests for PocketCode
// Tests the database seed/initial data setup

import { describe, it, expect } from 'vitest'
import { db } from '../src/db'
import { seed } from '../src/db/seed'

describe('PocketCode Seed Data', () => {
  it('should run seed successfully', async () => {
    // Run the seed function
    await seed()
    
    // Verify that seed data was created
    const providers = await db.select().from('providers')
    expect(providers).toBeDefined()
  })

  it('should have required seed data', async () => {
    const result = await db.execute(sql`SELECT COUNT(*) as count FROM providers`)
    expect(result.rows[0].count).toBeGreaterThan(0)
  })
})