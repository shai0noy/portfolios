// Only resolved plain strings live in module scope (safe across Worker requests).
// In-flight fetch() promises are scoped per request via WeakMap so Cloudflare
// Workers never shares I/O objects across concurrent request handlers.
let cachedCookie = null;
let cachedCrumb = null;
let cacheGeneration = 0;
const inflightByScope = new WeakMap();

export async function getYahooCrumb(scope) {
  if (cachedCookie && cachedCrumb) return { cookie: cachedCookie, crumb: cachedCrumb };
  if (scope) {
    const existing = inflightByScope.get(scope);
    if (existing && existing.startGeneration === cacheGeneration) return existing.promise;
  }

  const startGeneration = cacheGeneration;
  const promise = (async () => {
    const res = await fetch('https://fc.yahoo.com', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      redirect: 'manual'
    });

    const setCookie = res.headers.get('set-cookie');
    if (!setCookie) throw new Error("Failed to get Yahoo cookie");

    // Find A3 or B cookie
    const cookies = setCookie.split(',').map(s => s.trim());
    let targetCookie = null;
    for (const c of cookies) {
      const p = c.split(';')[0];
      if (p.startsWith('A3=') || p.startsWith('B=')) {
        targetCookie = p;
        break;
      }
    }

    if (!targetCookie) throw new Error("Failed to parse A3/B cookie: " + setCookie);

    const crumbRes = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Cookie': targetCookie
      }
    });

    if (!crumbRes.ok) {
      throw new Error(`Failed to fetch crumb: ${crumbRes.status} ${crumbRes.statusText}`);
    }

    const text = await crumbRes.text();
    if (text.includes('{') || text.includes('<') || text.length > 50) {
      throw new Error("Invalid crumb received (appears to be HTML or JSON): " + text.substring(0, 100));
    }

    // Only populate cache if clearYahooCache() wasn't called while this fetch was in flight
    if (cacheGeneration === startGeneration) {
      cachedCookie = targetCookie;
      cachedCrumb = text;
    }
    return { cookie: targetCookie, crumb: text };
  })();

  if (scope) {
    inflightByScope.set(scope, { promise, startGeneration });
  }
  try {
    return await promise;
  } finally {
    if (scope && inflightByScope.get(scope)?.promise === promise) {
      inflightByScope.delete(scope);
    }
  }
}

export function clearYahooCache(staleCrumb, scope) {
  if (!staleCrumb || cachedCrumb === staleCrumb) {
    cachedCookie = null;
    cachedCrumb = null;
    cacheGeneration++;
    if (scope && !staleCrumb) {
      inflightByScope.delete(scope);
    }
  }
}
