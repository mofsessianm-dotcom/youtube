/**
 * Writes the EpisodeStatus enum into packages/db/prisma/schema.prisma from the stage registry.
 * Run `pnpm db:gen-status` after adding a stage, then `pnpm db:migrate:dev` to create the
 * (additive) migration.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { episodeStatuses, findRepoRoot, renderStatusEnum, replaceStatusEnum } from '@tbbe/core';

const schemaPath = path.join(findRepoRoot(), 'packages/db/prisma/schema.prisma');
const before = readFileSync(schemaPath, 'utf8');
const after = replaceStatusEnum(before, renderStatusEnum(episodeStatuses()));
if (after === before) {
  console.log('EpisodeStatus enum is already up to date.');
} else {
  writeFileSync(schemaPath, after);
  console.log(`Updated EpisodeStatus in ${path.relative(process.cwd(), schemaPath)}.`);
}
