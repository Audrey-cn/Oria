/** IdGenerator port — stable scoped ids (item_*, turn_*, tool_*). */
export interface IdGenerator {
  next(scope: string): string;
}
