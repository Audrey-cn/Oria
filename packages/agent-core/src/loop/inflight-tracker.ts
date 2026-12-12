/**
 * InflightTracker — authoritative record of in-flight model/tool work.
 * Used to guarantee every started tool call is paired with a finished/error
 * event even on abort.
 */

export class InflightTracker {
  private readonly tools = new Map<string, { toolName: string }>();
  private modelRunning = false;

  beginModel(): void {
    this.modelRunning = true;
  }

  endModel(): void {
    this.modelRunning = false;
  }

  isModelRunning(): boolean {
    return this.modelRunning;
  }

  beginTool(toolCallId: string, toolName: string): void {
    this.tools.set(toolCallId, { toolName });
  }

  endTool(toolCallId: string): void {
    this.tools.delete(toolCallId);
  }

  /** Tool calls still open (e.g. when a turn aborts mid-execution). */
  drainOpenTools(): Array<{ toolCallId: string; toolName: string }> {
    const open = [...this.tools.entries()].map(([toolCallId, { toolName }]) => ({
      toolCallId,
      toolName,
    }));
    this.tools.clear();
    return open;
  }
}
