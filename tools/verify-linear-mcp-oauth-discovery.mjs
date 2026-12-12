const resource = 'https://mcp.linear.app/mcp';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function bearerParameter(header, name) {
  const match = header.match(new RegExp(`(?:^|[,\\s])${name}="([^"]+)"`, 'i'));
  return match?.[1];
}

const challengeResponse = await fetch(resource, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  redirect: 'manual',
});
assert(
  challengeResponse.status === 401,
  `Expected Linear MCP 401 challenge, got ${challengeResponse.status}.`
);
const challenge = challengeResponse.headers.get('www-authenticate') ?? '';
const metadataUrl = bearerParameter(challenge, 'resource_metadata');
assert(metadataUrl, 'Linear challenge omitted resource_metadata.');

const protectedMetadata = await fetch(metadataUrl).then((response) => {
  assert(response.ok, `Linear protected-resource metadata returned ${response.status}.`);
  return response.json();
});
assert(
  protectedMetadata.resource === resource,
  'Linear protected-resource metadata changed its canonical resource.'
);
assert(
  Array.isArray(protectedMetadata.authorization_servers) &&
    protectedMetadata.authorization_servers.length > 0,
  'Linear protected-resource metadata omitted authorization_servers.'
);
const issuer = protectedMetadata.authorization_servers[0];
assert(new URL(issuer).protocol === 'https:', 'Linear issuer is not HTTPS.');

const issuerUrl = new URL(issuer);
const discoveryUrl = new URL(
  `/.well-known/oauth-authorization-server${issuerUrl.pathname === '/' ? '' : issuerUrl.pathname}`,
  issuerUrl
);
const authorizationMetadata = await fetch(discoveryUrl).then((response) => {
  assert(response.ok, `Linear authorization metadata returned ${response.status}.`);
  return response.json();
});
assert(authorizationMetadata.issuer === issuer, 'Linear authorization metadata issuer mismatch.');
for (const field of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) {
  assert(
    new URL(authorizationMetadata[field]).protocol === 'https:',
    `Linear ${field} is not HTTPS.`
  );
}
assert(
  authorizationMetadata.code_challenge_methods_supported?.includes('S256'),
  'Linear authorization metadata omitted PKCE S256.'
);
assert(
  authorizationMetadata.grant_types_supported?.includes('authorization_code') &&
    authorizationMetadata.grant_types_supported?.includes('refresh_token'),
  'Linear authorization metadata omitted authorization_code or refresh_token.'
);

console.log(
  JSON.stringify({
    ok: true,
    provider: 'Linear',
    resourceBound: true,
    issuerValidated: true,
    dynamicRegistration: true,
    pkceS256: true,
    refreshGrant: true,
    accountAuthorizationClaimed: false,
  })
);
