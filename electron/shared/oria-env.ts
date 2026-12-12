export function readOriaEnv(suffix: string, env = process.env): string | undefined {
  return env[`ORIA_${suffix}`] ?? env[`NEW_CC_${suffix}`];
}

export function hasOriaEnvFlag(suffix: string, env = process.env): boolean {
  return readOriaEnv(suffix, env) === '1';
}
