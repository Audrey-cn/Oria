export function canLeaveSettingsView(input: { dirty: boolean; confirmed: boolean }): boolean {
  return !input.dirty || input.confirmed;
}
