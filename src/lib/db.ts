import { PrismaClient } from '@prisma/client'
import { PrismaLibSQL } from '@prisma/adapter-libsql'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

/**
 * Two persistence modes:
 *  - local / self-hosted: SQLite file via DATABASE_URL (default)
 *  - serverless (e.g. Vercel): hosted SQLite via Turso — set TURSO_DATABASE_URL
 *    (libsql://...) and TURSO_AUTH_TOKEN, then run `bun run db:turso` once to
 *    create the schema.
 */
function instantiateClient(): PrismaClient {
  const tursoUrl = process.env.TURSO_DATABASE_URL
  if (tursoUrl) {
    return new PrismaClient({
      adapter: new PrismaLibSQL({
        url: tursoUrl,
        authToken: process.env.TURSO_AUTH_TOKEN || undefined,
      }),
      log: ['query'],
    })
  }
  return new PrismaClient({
    // Query logging is dev-only noise; production logs errors only.
    log: process.env.NODE_ENV === 'production' ? ['error'] : ['query'],
  })
}

export const db =
  globalForPrisma.prisma ??
  instantiateClient()

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db
