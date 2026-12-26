function* causes(error: unknown) {
  const seen = new Set<object>();
  while (error && typeof error === 'object' && !seen.has(error)) {
    yield error;
    seen.add(error);
    error = 'cause' in error ? error.cause : undefined;
  }
}

export function isUniqueViolation(error: unknown): boolean {
  for (const cause of causes(error)) {
    if ('code' in cause) return String(cause.code) === '23505';
  }
  return false;
}

export function pgConstraint(error: unknown): string | undefined {
  for (const cause of causes(error)) {
    if ('constraint_name' in cause && typeof cause.constraint_name === 'string') {
      return cause.constraint_name;
    }
    if ('constraint' in cause && typeof cause.constraint === 'string') {
      return cause.constraint;
    }
  }
  return undefined;
}
