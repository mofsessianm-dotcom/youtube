export const STATUS_ENUM_START = '// <generated:EpisodeStatus>';
export const STATUS_ENUM_END = '// </generated:EpisodeStatus>';

export function renderStatusEnum(statuses: readonly string[]): string {
  return [
    `${STATUS_ENUM_START} Generated from the stage registry: run \`pnpm db:gen-status\`, don't edit.`,
    'enum EpisodeStatus {',
    ...statuses.map((s) => `  ${s}`),
    '}',
    STATUS_ENUM_END,
  ].join('\n');
}

/** Replaces the generated block in a schema.prisma source. Throws if the markers are missing. */
export function replaceStatusEnum(schema: string, block: string): string {
  const start = schema.indexOf(STATUS_ENUM_START);
  const end = schema.indexOf(STATUS_ENUM_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error('schema.prisma is missing the generated EpisodeStatus markers');
  }
  return schema.slice(0, start) + block + schema.slice(end + STATUS_ENUM_END.length);
}

/** Reads the enum values currently in a schema.prisma source. */
export function readStatusEnum(schema: string): string[] {
  const match = /enum EpisodeStatus \{([^}]*)\}/.exec(schema);
  if (!match?.[1]) return [];
  return match[1]
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//'));
}
