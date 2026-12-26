import 'reflect-metadata';
import { PrismaClient } from '@prisma/client';
import { bootstrapInitialAdmin } from '../bootstrap/bootstrap';
import { loadLocalEnv } from '../env';

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

const USAGE =
  'Usage: node dist/cli/bootstrap.js --email <email> --password <password> --org-name <name> --org-slug <slug> [--name <displayName>]';

async function main(): Promise<void> {
  loadLocalEnv();
  const email = readArg('email');
  const password = readArg('password');
  const organizationName = readArg('org-name');
  const organizationSlug = readArg('org-slug');
  const displayName = readArg('name');
  if (!email || !password || !organizationName || !organizationSlug) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const prisma = new PrismaClient();
  try {
    const result = await bootstrapInitialAdmin(prisma, {
      email,
      password,
      displayName,
      organizationName,
      organizationSlug,
    });
    console.log(
      `Bootstrapped organization ${result.organizationId} with initial admin principal ${result.principalId}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
