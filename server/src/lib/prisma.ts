import { PrismaClient } from '@prisma/client';

let singletonPrisma: PrismaClient | undefined;

export function getPrismaClient(): PrismaClient {
  if (!singletonPrisma) {
    singletonPrisma = new PrismaClient();
  }
  return singletonPrisma;
}

export type DbClient = PrismaClient;
