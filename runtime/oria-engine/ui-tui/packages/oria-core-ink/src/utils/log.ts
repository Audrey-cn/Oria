export function logError(error: unknown): void {
  if (!process.env.ORIA_CORE_INK_DEBUG_ERRORS) {
    return
  }

  console.error(error)
}
