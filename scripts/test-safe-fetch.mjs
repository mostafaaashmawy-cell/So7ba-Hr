/**
 * Zero-dependency unit & SSRF regression test suite for lib/security/safeFetch.ts
 * Run with: node scripts/test-safe-fetch.mjs
 */
import assert from 'node:assert/strict';
import {
  SafeFetchError,
  checkMapsResolveRateLimit,
  extractCoordinates,
  isBlockedIpAddress,
  resolveMapsCoordinates,
  validateMapsUrl,
} from '../lib/security/safeFetch.ts';

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}:`, err instanceof Error ? err.message : err);
  }
}

async function expectRejectedUrl(label, url) {
  await runCase(`reject URL: ${label}`, async () => {
    let threw = false;
    try {
      validateMapsUrl(url);
    } catch (err) {
      assert.ok(err instanceof SafeFetchError, 'Expected SafeFetchError');
      threw = true;
    }
    assert.equal(threw, true, `Expected ${url} to be rejected`);
  });
}

// 1. Mandatory blocked URL cases from PR A1 spec
await expectRejectedUrl('AWS/cloud metadata HTTP IP', 'http://169.254.169.254/');
await expectRejectedUrl('AWS/cloud metadata HTTPS IP', 'https://169.254.169.254/latest/meta-data/');
await expectRejectedUrl('localhost', 'https://localhost');
await expectRejectedUrl('IPv4 loopback literal', 'https://127.0.0.1');
await expectRejectedUrl('IPv6 loopback literal', 'https://[::1]/');
await expectRejectedUrl('arbitrary external domain', 'https://evil.com/');
await expectRejectedUrl('subdomain spoof google.com.evil.com', 'https://google.com.evil.com/');
await expectRejectedUrl('userinfo spoof maps.app.goo.gl@evil.com', 'https://maps.app.goo.gl@evil.com/');
await expectRejectedUrl('non-standard port 8443', 'https://maps.google.com:8443/maps');
await expectRejectedUrl('goo.gl non-maps path', 'https://goo.gl/something-else');
await expectRejectedUrl('g.co non-kgs path', 'https://g.co/something-else');
await expectRejectedUrl('integer IPv4 literal', 'https://2130706433/');

// 2. Private / special IP range classifier tests
for (const blockedIp of [
  '127.0.0.1',
  '10.0.0.5',
  '172.16.0.1',
  '172.31.255.254',
  '192.168.1.1',
  '169.254.169.254',
  '100.64.0.1',
  '100.127.255.254',
  '0.0.0.0',
  '224.0.0.1',
  '::1',
  '::',
  'fc00::1',
  'fd12:3456:789a::1',
  'fe80::1',
  '::ffff:127.0.0.1',
  '::ffff:169.254.169.254',
  '::ffff:142.250.185.78',
  '64:ff9b::169.254.169.254',
]) {
  await runCase(`block IP ${blockedIp}`, async () => {
    assert.equal(isBlockedIpAddress(blockedIp), true);
  });
}

for (const publicIp of ['142.250.185.78', '8.8.8.8', '2a00:1450:4001:82f::200e']) {
  await runCase(`allow public IP ${publicIp}`, async () => {
    assert.equal(isBlockedIpAddress(publicIp), false);
  });
}

// 3. Mocked redirect-to-private-IP and DNS-rebinding-style private resolution cases
await runCase('block redirect from maps.app.goo.gl to http://169.254.169.254/', async () => {
  let fetchCount = 0;
  await assert.rejects(
    () =>
      resolveMapsCoordinates('https://maps.app.goo.gl/abc123', {
        lookupFn: async () => [{ address: '142.250.185.78', family: 4 }],
        fetchFn: async () => {
          fetchCount += 1;
          return new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          });
        },
      }),
    (err) => err instanceof SafeFetchError && err.code === 'INVALID_URL'
  );
  assert.equal(fetchCount, 1);
});

await runCase('block redirect hop whose DNS resolves to private IP 169.254.169.254', async () => {
  await assert.rejects(
    () =>
      resolveMapsCoordinates('https://maps.app.goo.gl/abc123', {
        lookupFn: async (host) =>
          host === 'maps.app.goo.gl'
            ? [{ address: '142.250.185.78', family: 4 }]
            : [{ address: '169.254.169.254', family: 4 }],
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://www.google.com/maps/place/Cairo' },
          }),
      }),
    (err) => err instanceof SafeFetchError && err.code === 'PRIVATE_ADDRESS'
  );
});

// 4. Valid Google Maps links & direct coordinates
await runCase('valid Google Maps URL with @lat,lng resolves with zero network calls', async () => {
  let fetchCalled = false;
  const res = await resolveMapsCoordinates(
    'https://www.google.com/maps/place/Cairo/@30.0444196,31.2357116,15z',
    {
      lookupFn: async () => {
        fetchCalled = true;
        return [{ address: '142.250.185.78', family: 4 }];
      },
      fetchFn: async () => {
        fetchCalled = true;
        throw new Error('Should not fetch when URL already has coordinates');
      },
    }
  );
  assert.equal(fetchCalled, false);
  assert.equal(res.lat, 30.0444196);
  assert.equal(res.lng, 31.2357116);
});

await runCase('valid maps.app.goo.gl short link following redirect to Google Maps coords', async () => {
  let hops = 0;
  const res = await resolveMapsCoordinates('https://maps.app.goo.gl/shortCairoLink', {
    lookupFn: async () => [{ address: '142.250.185.78', family: 4 }],
    fetchFn: async () => {
      hops += 1;
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://www.google.com.eg/maps/place/Cairo/@30.0444,31.2357,17z',
        },
      });
    },
  });
  assert.equal(hops, 1);
  assert.equal(res.lat, 30.0444);
  assert.equal(res.lng, 31.2357);
});

await runCase('valid short link resolving coordinates from bounded HTML og:url', async () => {
  const html = `<!doctype html><html><head><meta property="og:url" content="https://www.google.com/maps/place/Nasr+City/@30.0561,31.3301,15z"></head><body></body></html>`;
  const res = await resolveMapsCoordinates('https://goo.gl/maps/nasrCityRef', {
    lookupFn: async () => [{ address: '142.250.185.78', family: 4 }],
    fetchFn: async () =>
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
  });
  assert.equal(res.lat, 30.0561);
  assert.equal(res.lng, 31.3301);
});

await runCase('short link with NO coordinates in final URL or og:url rejects instead of returning server-region HTML coords (Virginia bug)', async () => {
  const virginiaHtml = `<!doctype html><html><head><meta property="og:url" content="https://www.google.com/maps/place/Some+Place"></head><body><script>window.APP_INITIALIZATION_STATE=[[[39.0437,-77.4875],"/@39.0437,-77.4875,15z","!3d39.0437!4d-77.4875"]];</script></body></html>`;
  await assert.rejects(
    () =>
      resolveMapsCoordinates('https://maps.app.goo.gl/noCoordsShortLink', {
        lookupFn: async () => [{ address: '142.250.185.78', family: 4 }],
        fetchFn: async (url) => {
          if (url.includes('maps.app.goo.gl')) {
            return new Response(null, {
              status: 302,
              headers: { location: 'https://www.google.com/maps/place/Some+Place?entry=ttu' },
            });
          }
          return new Response(virginiaHtml, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        },
      }),
    (err) =>
      err instanceof SafeFetchError &&
      err.code === 'COORDS_NOT_FOUND' &&
      err.httpStatus === 422 &&
      err.message.includes('coordinates')
  );
});

await runCase('valid short link with !3d..!4d.. in og:url resolves cleanly', async () => {
  const html = `<!doctype html><html><head><meta content="https://www.google.com/maps/place/Cairo/data=!3d30.0444!4d31.2357" property="og:url"></head><body></body></html>`;
  const res = await resolveMapsCoordinates('https://maps.app.goo.gl/embedPinRef', {
    lookupFn: async () => [{ address: '142.250.185.78', family: 4 }],
    fetchFn: async () =>
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
  });
  assert.equal(res.lat, 30.0444);
  assert.equal(res.lng, 31.2357);
});

await runCase('short link redirecting to dropped-pin ?q=lat,lng URL resolves cleanly', async () => {
  const res = await resolveMapsCoordinates('https://maps.app.goo.gl/droppedPinQ', {
    lookupFn: async () => [{ address: '142.250.185.78', family: 4 }],
    fetchFn: async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://maps.google.com/?q=30.0444,31.2357&entry=gps' },
      }),
  });
  assert.equal(res.lat, 30.0444);
  assert.equal(res.lng, 31.2357);
});

await runCase('short link redirecting to ?ll=lat,lng URL resolves cleanly', async () => {
  const res = await resolveMapsCoordinates('https://maps.app.goo.gl/droppedPinLL', {
    lookupFn: async () => [{ address: '142.250.185.78', family: 4 }],
    fetchFn: async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://www.google.com/maps?ll=30.0561,31.3301' },
      }),
  });
  assert.equal(res.lat, 30.0561);
  assert.equal(res.lng, 31.3301);
});

await runCase('short link with ?q=lat,lng only in HTML body (not final URL) still rejects', async () => {
  const html = `<!doctype html><html><head><meta property="og:url" content="https://www.google.com/maps/place/Cairo"></head><body><a href="https://maps.google.com/?q=39.0437,-77.4875">Server IP</a></body></html>`;
  await assert.rejects(
    () =>
      resolveMapsCoordinates('https://maps.app.goo.gl/htmlOnlyQParam', {
        lookupFn: async () => [{ address: '142.250.185.78', family: 4 }],
        fetchFn: async () =>
          new Response(html, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
      }),
    (err) => err instanceof SafeFetchError && err.code === 'COORDS_NOT_FOUND'
  );
});

await runCase('direct "lat, lng" string resolves without fetch', async () => {
  const coords = extractCoordinates('30.0444, 31.2357');
  assert.deepEqual(coords, { lat: 30.0444, lng: 31.2357 });
});

await runCase('per-user rate limiter blocks 21st request within 5-minute window', async () => {
  const testUser = '00000000-0000-0000-0000-000000000099';
  const baseNow = 1_800_000_000_000;
  for (let i = 0; i < 20; i++) {
    assert.equal(checkMapsResolveRateLimit(testUser, baseNow + i * 100).allowed, true);
  }
  const blocked = checkMapsResolveRateLimit(testUser, baseNow + 2500);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
