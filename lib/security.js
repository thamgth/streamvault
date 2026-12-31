import dns from 'node:dns/promises';
import net from 'node:net';
import crypto from 'node:crypto';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function isPrivateOrReservedIp(ip) {
  if (!ip || typeof ip !== 'string') return true;
  const clean = ip.trim().toLowerCase();

  // Strip IPv6 zone ID if present
  const zoneIdx = clean.indexOf('%');
  const addr = zoneIdx >= 0 ? clean.slice(0, zoneIdx) : clean;

  if (net.isIPv4(addr)) {
    const parts = addr.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(addr)) {
    if (addr === '::' || addr === '::1') return true;
    // IPv4-mapped IPv6 ::ffff:a.b.c.d
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
    if (v4Mapped) {
      return isPrivateOrReservedIp(v4Mapped[1]);
    }
    // IPv4-mapped IPv6 hex form ::ffff:xxxx:xxxx
    const v4MappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(addr);
    if (v4MappedHex) {
      const hi = parseInt(v4MappedHex[1], 16);
      const lo = parseInt(v4MappedHex[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIp(ipv4);
    }
    if (/^(fc|fd)/i.test(addr)) return true; // fc00::/7 ULA
    if (/^fe[89ab]/i.test(addr)) return true; // fe80::/10 link-local
    if (/^ff/i.test(addr)) return true; // multicast
    return false;
  }

  return true;
}

export async function validatePublicUrl(rawUrl, options = {}) {
  const { allowPrivate = false } = options;

  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('URL invalide. Vérifiez qu’elle commence bien par http:// ou https://');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Protocole non supporté (${parsed.protocol}). Seuls http:// et https:// sont autorisés.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('Les URL contenant des identifiants intégrés ne sont pas autorisées.');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new Error('Nom d’hôte manquant dans l’URL.');
  }

  if (!allowPrivate) {
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      throw new Error('Accès aux adresses locales interdit pour des raisons de sécurité.');
    }

    if (net.isIP(hostname)) {
      if (isPrivateOrReservedIp(hostname)) {
        throw new Error('Accès aux adresses IP privées ou locales interdit.');
      }
    } else {
      let records;
      try {
        records = await dns.lookup(hostname, { all: true, verbatim: true });
      } catch {
        throw new Error(`Impossible de résoudre le domaine « ${hostname} ». Vérifiez votre connexion ou l’URL.`);
      }
      if (!records || records.length === 0) {
        throw new Error(`Aucune adresse IP trouvée pour « ${hostname} ».`);
      }
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          throw new Error(`Le domaine « ${hostname} » pointe vers une adresse IP privée ou locale interdite.`);
        }
      }
    }
  }

  return parsed;
}

export async function safeFetch(rawUrl, options = {}) {
  const {
    method = 'GET',
    headers = {},
    timeoutMs = 15000,
    maxRedirects = 6,
    allowPrivate = false,
    signal: externalSignal
  } = options;

  let currentUrl = String(rawUrl || '').trim();
  const visited = new Set();

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const parsed = await validatePublicUrl(currentUrl, { allowPrivate });
    const normalized = parsed.href;
    if (visited.has(normalized)) {
      throw new Error('Boucle de redirection détectée.');
    }
    visited.add(normalized);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    const onExternalAbort = () => controller.abort(externalSignal.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw externalSignal.reason || new Error('Requête annulée.');
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    let response;
    try {
      const mergedHeaders = {
        'User-Agent': DEFAULT_USER_AGENT,
        'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
        ...headers
      };
      response = await fetch(normalized, {
        method,
        headers: mergedHeaders,
        redirect: 'manual',
        signal: controller.signal
      });
    } catch (err) {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      if (controller.signal.aborted && controller.signal.reason?.message === 'timeout') {
        throw new Error(`Délai d’attente dépassé (${Math.round(timeoutMs / 1000)} s) pour contacter le site.`);
      }
      throw err;
    }

    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { response, finalUrl: normalized };
      }
      // Cancel body of redirect response so socket can be reused
      if (response.body) {
        try { await response.body.cancel(); } catch { /* ignore */ }
      }
      currentUrl = new URL(location, normalized).href;
      continue;
    }

    return { response, finalUrl: normalized };
  }

  throw new Error(`Trop de redirections (${maxRedirects}).`);
}

export async function readResponseTextWithLimit(response, maxBytes = 6 * 1024 * 1024) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      break;
    }
    chunks.push(Buffer.from(value));
  }

  const buffer = Buffer.concat(chunks);
  const ct = response.headers.get('content-type') || '';
  const charsetMatch = /charset=([a-z0-9_-]+)/i.exec(ct);
  const charset = charsetMatch ? charsetMatch[1].toLowerCase() : 'utf-8';
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

export function createCsrfToken() {
  return crypto.randomBytes(24).toString('base64url');
}

export function timingSafeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function isAllowedLocalHost(hostHeader, expectedPort) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const clean = hostHeader.trim().toLowerCase();
  const allowed = new Set([
    `127.0.0.1:${expectedPort}`,
    `localhost:${expectedPort}`,
    `[::1]:${expectedPort}`,
    '127.0.0.1',
    'localhost',
    '[::1]'
  ]);
  return allowed.has(clean);
}

export function isAllowedOrigin(originHeader, expectedPort) {
  if (!originHeader) return true; // non-browser / curl requests validated by CSRF token
  try {
    const u = new URL(originHeader);
    if (u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    const isLoopback = h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
    const portOk = !u.port || u.port === String(expectedPort);
    return isLoopback && portOk;
  } catch {
    return false;
  }
}

export function validateSafeReferer(referer) {
  if (!referer || typeof referer !== 'string') return undefined;
  const trimmed = referer.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.href;
    }
  } catch {
    // ignore invalid referer
  }
  return undefined;
}
