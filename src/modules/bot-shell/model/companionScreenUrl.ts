/** The bridge grants access through a random capability path on an IPv4 loopback port. */
export function isCompanionScreenUrl(url: string): boolean {
  const port = /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/[a-f0-9]{32}$/.exec(url)?.[1];
  return !!port && Number(port) <= 65535;
}
