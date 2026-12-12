// SSH identity files can use absolute, relative, tilde and UNC paths. Reject pasted key records.
export function isSshIdentityPath(value: string): boolean {
  return (
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) &&
    !/-----BEGIN [^-]*KEY-----|---- BEGIN SSH2 .* KEY ----/i.test(value) &&
    !/^\s*(?:PuTTY-User-Key-File-\d+:|(?:ssh-|ecdsa-|sk-)[\w@.-]+\s+AAAA[\w+/]+=*(?:\s|$)|b3BlbnNzaC1rZXktdjE)/i.test(
      value
    )
  );
}
