export async function runDatabaseWrite(write: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await write()) === true;
  } catch {
    return false;
  }
}
