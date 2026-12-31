/**
 * Pulse Verify: strict JSON semantic comparison, never a proof of server-side
 * authorization. Keep data local: diagnostics include code/side only, no values,
 * arbitrary field names, URLs, credentials or exception messages.
 */
const DEFAULT_FORBIDDEN = Object.freeze([
  'authorization', 'proxyauthorization', 'cookie', 'setcookie',
  'password', 'passwd', 'passphrase', 'secret', 'clientsecret', 'apisecret',
  'apikey', 'xapikey', 'privatekey', 'credential', 'credentials', 'bearer',
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'authtoken', 'jwt',
  'initdata', 'rawinitdata', 'telegraminitdata', 'tgwebappdata', 'sessiontoken',
  'sessioncookie', 'otp', 'totp', 'oneTimePassword', 'verificationcode',
]);
const normalized = key => key.toLowerCase().replace(/[^a-z0-9]/g, '');
const DEFAULT_LIMITS = Object.freeze({ maxDepth: 64, maxNodes: 100_000, maxChars: 4 * 1024 * 1024 });

export class CanonicalDataError extends Error {
  constructor(code) {
    super(code); // Never attach user data, original exception or field names.
    this.name = 'CanonicalDataError';
    this.code = code;
  }
}

/**
 * Return a canonical string of strict, finite JSON data; object key ordering is
 * irrelevant, array ordering remains meaningful. The returned string contains
 * the data, so keep it internal and do not log/export it. Secret-like *field
 * names* are rejected by default; this defense does not infer secrets in free
 * text. Only pass JSON data from a trusted schema/adapter, never executable
 * objects or proxies. The limits are local resource guards, not network limits.
 */
export function canonicalJSON(value, { forbiddenFields = [], limits = {} } = {}) {
  const forbidden = new Set(DEFAULT_FORBIDDEN.map(normalized));
  if (!Array.isArray(forbiddenFields) || forbiddenFields.some(x => typeof x !== 'string')) {
    throw new CanonicalDataError('INVALID_POLICY');
  }
  for (const name of forbiddenFields) forbidden.add(normalized(name));
  const bounds = { ...DEFAULT_LIMITS, ...limits };
  for (const key of Object.keys(DEFAULT_LIMITS)) {
    if (!Number.isSafeInteger(bounds[key]) || bounds[key] < 1 || bounds[key] > DEFAULT_LIMITS[key]) {
      throw new CanonicalDataError('INVALID_POLICY');
    }
  }
  let nodes = 0;
  let chars = 0;
  const ancestors = new Set();
  const fail = code => { throw new CanonicalDataError(code); };
  function charge(count) {
    chars += count;
    if (chars > bounds.maxChars) fail('SIZE_LIMIT');
  }
  function quoted(s) {
    if (s.length > bounds.maxChars - chars) fail('SIZE_LIMIT');
    const result = JSON.stringify(s);
    charge(result.length);
    return result;
  }
  function walk(v, depth) {
    if (++nodes > bounds.maxNodes || depth > bounds.maxDepth) fail('SIZE_LIMIT');
    if (v === null) { charge(4); return 'null'; }
    if (typeof v === 'string') return quoted(v);
    if (typeof v === 'boolean') { const x = v ? 'true' : 'false'; charge(x.length); return x; }
    if (typeof v === 'number' && Number.isFinite(v)) { const x = JSON.stringify(v); charge(x.length); return x; }
    if (typeof v !== 'object') fail('NON_JSON');
    if (ancestors.has(v)) fail('NON_JSON');
    ancestors.add(v);
    try {
      const keys = Reflect.ownKeys(v);
      if (keys.length > bounds.maxNodes - nodes + 1) fail('SIZE_LIMIT');
      if (Array.isArray(v)) {
        if (v.length > bounds.maxNodes - nodes || keys.length !== v.length + 1) fail('NON_JSON');
        const parts = [];
        charge(2 + Math.max(0, v.length - 1));
        for (let i = 0; i < v.length; i++) {
          const d = Object.getOwnPropertyDescriptor(v, String(i));
          if (!d || !d.enumerable || !Object.hasOwn(d, 'value')) fail('NON_JSON');
          parts.push(walk(d.value, depth + 1));
        }
        return '[' + parts.join(',') + ']';
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) fail('NON_JSON');
      if (keys.some(key => typeof key !== 'string')) fail('NON_JSON');
      const sorted = keys.sort();
      charge(2 + Math.max(0, sorted.length - 1));
      const parts = [];
      for (const key of sorted) {
        if (forbidden.has(normalized(key))) fail('FORBIDDEN_FIELD');
        const d = Object.getOwnPropertyDescriptor(v, key);
        if (!d || !d.enumerable || !Object.hasOwn(d, 'value')) fail('NON_JSON');
        const encodedKey = quoted(key);
        charge(1);
        parts.push(encodedKey + ':' + walk(d.value, depth + 1));
      }
      return '{' + parts.join(',') + '}';
    } finally { ancestors.delete(v); }
  }
  try { return walk(value, 0); }
  catch (error) {
    if (error instanceof CanonicalDataError) throw error;
    throw new CanonicalDataError('NON_JSON');
  }
}

/**
 * Compare JSON outputs exactly (apart from JSON object-key order and -0/0).
 * Optional policy must be a synchronous, trusted, side-effect-free predicate
 * `(value, {side, context}) => true|false`; required to return true on BOTH
 * reference and candidate. It receives fresh JSON snapshots, not source objects.
 * Passing tests is not authorization: enforce ACLs, tenant boundaries, writes,
 * inventory and pricing on the authoritative server as usual.
 *
 * @returns {{ok:boolean, issues:Array<{code:string,side?:string}>}}
 */
export function verifyEquivalent(reference, candidate, { policy, context, forbiddenFields = [], limits } = {}) {
  const issues = [];
  const data = Object.create(null);
  for (const [side, value] of [['reference', reference], ['candidate', candidate]]) {
    try {
      data[side] = canonicalJSON(value, { forbiddenFields, limits });
    } catch (error) {
      issues.push({ code: error instanceof CanonicalDataError ? error.code : 'NON_JSON', side });
    }
  }
  if (policy !== undefined) {
    if (typeof policy !== 'function') { issues.push({ code: 'INVALID_POLICY' }); }
    else for (const side of ['reference', 'candidate']) {
      if (data[side] === undefined) continue;
      try {
        const passed = policy(JSON.parse(data[side]), { side, context });
        if (passed !== true) {
          // Reject async/thenable policy results and consume a rejection to avoid
          // unhandled promise rejections (policies must be synchronous).
          if (passed && typeof passed.then === 'function') Promise.resolve(passed).catch(() => {});
          issues.push({ code: 'POLICY_DENIED', side });
        }
      } catch { issues.push({ code: 'POLICY_ERROR', side }); }
    }
  }
  if (data.reference !== undefined && data.candidate !== undefined && data.reference !== data.candidate) {
    issues.push({ code: 'SEMANTIC_MISMATCH' });
  }
  return { ok: issues.length === 0, issues };
}
