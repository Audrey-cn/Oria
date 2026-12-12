/** Clock port — system time abstraction (testability). */
export interface Clock {
  nowIso(): string;
}
