/*
 * jcs.mjs - RFC 8785, JSON Canonicalization Scheme (JCS).
 *
 * One dependency-free ES module. Named export:
 *
 *     canonicalize(value) -> string
 *
 * The return value is the canonical JSON text; its UTF-8 encoding is what you
 * sign, hash or compare. Only standard ECMAScript built-ins are used, so the
 * module also runs in browsers, workers, Deno and Bun, not just Node 20+.
 *
 * What canonicalize accepts, and why
 *
 * RFC 8785 canonicalizes the kind of value JSON.parse returns (section 3.1,
 * the I-JSON constraints). This module therefore accepts exactly the JSON
 * data model - null, booleans, finite numbers, well-formed Unicode strings,
 * arrays, plain objects - and REFUSES everything else with a TypeError. A
 * value silently dropped or rewritten before signing can change the meaning
 * of a document.
 *
 *   - NaN, Infinity, -Infinity anywhere in the value
 *       Section 3.2.2.3 requires ECMAScript's Number::toString, which has no
 *       form for them. JSON.stringify would leak a "null" (or the string
 *       "NaN") into the signed bytes instead; a signer wants the refusal.
 *   - A string or property name that is not well-formed UTF-16: a lone high
 *     surrogate, a lone low surrogate, or a reversed pair (section 3.2.2.2)
 *       Its canonical form does not exist, so it is refused - invalid UTF-16 input raises a TypeError.
 *   - undefined, functions, symbols, BigInt (outside section 3.1's model)
 *       JSON.stringify drops some of these and converts others (BigInt by
 *       throwing, functions and undefined to null inside arrays); for
 *       signing, every such value is refused loudly instead.
 *   - Cycles: a value that contains itself cannot be canonicalized.
 *   - Sparse-array holes: not JSON data; JSON.parse never returns them.
 *   - Non-plain objects (Date, Map, Set, RegExp, boxed primitives, class
 *     instances, ...): outside the JSON data model. They are recognized by
 *     having a prototype other than Object.prototype (or null). An object
 *     from another JS realm escapes this recognition, as it escapes any
 *     same-realm structural check.
 *
 * An object's "toJSON" property, if present, is an ordinary property and is
 * serialized verbatim: honoring JSON.stringify's toJSON hook would silently
 * replace the value being signed. Non-index own properties of an array are
 * ignored - JSON.parse never creates any - and a hole serializes as nothing,
 * because the refusal above fires first.
 *
 * Canonicalization, per RFC 8785 section 3.2
 *
 *   - Numbers (3.2.2.3): ECMAScript Number::toString's base-10 form, which
 *     is String(number) on any conforming engine; minus zero serializes as
 *     "0", formatting the Number value already present in memory.
 *   - Strings (3.2.2.1 and 3.2.2.2): kept exactly as given, with no Unicode
 *     normalization (3.1); the only escapes are \\, \", \b, \t, \n, \f, \r
 *     and \u00xx (lowercase hex) for the other code units below 0x20. Every
 *     other code unit stays raw: slash, DEL 0x7f, U+0080, U+2028, U+2029.
 *   - Object members (3.2.3): ascending UTF-16 code-unit order of names -
 *     the ECMAScript relational order of strings - so U+1F600 (code units
 *     D83D DE00) sorts before U+FB33, which code-point or UTF-8 byte order
 *     would reverse. No locale is consulted.
 *
 * Written from the RFC 8785 specification. Test vectors and test logs are not included.
 */

const shortEscape = []
shortEscape[8] = '\\b'
shortEscape[9] = '\\t'
shortEscape[10] = '\\n'
shortEscape[12] = '\\f'
shortEscape[13] = '\\r'
const ESCAPED = []
for (let c = 0; c < 0x20; c++) ESCAPED[c] = shortEscape[c] ?? '\\u00' + c.toString(16).padStart(2, '0')
ESCAPED[0x22] = '\\"'
ESCAPED[0x5c] = '\\\\'

const hex4 = (c) => c.toString(16).toUpperCase().padStart(4, '0')

// JSON quoted-string form of a well-formed UTF-16 string; throws on any
// unpaired surrogate, per RFC 8785 section 3.2.2.2.
function quote (text) {
  let out = '"'
  let at = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x20 || c === 0x22 || c === 0x5c) {
      out += text.slice(at, i) + ESCAPED[c]
      at = i + 1
    } else if (c >= 0xd800) {
      if (c < 0xdc00) {
        // High surrogate: canonical only when a low surrogate follows.
        const next = text.charCodeAt(i + 1)
        if (!(next >= 0xdc00 && next <= 0xdfff)) {
          throw new TypeError('jcs: string is not well-formed UTF-16: lone high surrogate U+' + hex4(c) + ' at index ' + i)
        }
        i++ // the pair stays raw; the loop skips its mate
      } else if (c < 0xe000) {
        throw new TypeError('jcs: string is not well-formed UTF-16: lone low surrogate U+' + hex4(c) + ' at index ' + i)
      }
    }
  }
  return at === 0 ? '"' + text + '"' : out + text.slice(at) + '"'
}

const memberOrder = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)

const kindOf = (value) => {
  const kind = typeof value
  if (kind === 'function') return 'a function'
  if (kind === 'undefined') return 'undefined'
  if (kind === 'bigint') return 'a BigInt'
  if (kind === 'symbol') return 'a symbol'
  return 'a value of type ' + kind
}

const what = (value) => {
  try { return 'a ' + Object.prototype.toString.call(value).slice(8, -1) } catch { return 'an exotic object' }
}

// One array or plain object (both already absent from ancestors).
function container (value, ancestors) {
  if (ancestors.has(value)) throw new TypeError('jcs: a cyclic value cannot be canonicalized')
  ancestors.add(value)
  let out
  if (Array.isArray(value)) {
    out = '['
    for (let i = 0; i < value.length; i++) {
      if (i !== 0) out += ','
      out += outer(value[i], ancestors)
    }
    out = out + ']'
  } else {
    const proto = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype) {
      throw new TypeError('jcs: refusing ' + what(value) + ': not a plain object of the JSON data model')
    }
    const members = Object.entries(value)
    members.sort(memberOrder)
    out = '{'
    for (let i = 0; i < members.length; i++) {
      const pair = members[i]
      if (i !== 0) out += ','
      out += quote(pair[0]) + ':' + outer(pair[1], ancestors)
    }
    out = out + '}'
  }
  ancestors.delete(value)
  return out
}

// Any non-container position: array element or member value.
function outer (value, ancestors) {
  const kind = typeof value
  if (kind === 'string') return quote(value)
  if (kind === 'number') {
    if (Number.isFinite(value)) return String(value)
    throw new TypeError('jcs: refusing the non-finite number ' + String(value))
  }
  if (kind === 'object') return value === null ? 'null' : container(value, ancestors)
  if (kind === 'boolean') return value ? 'true' : 'false'
  throw new TypeError('jcs: refusing ' + kindOf(value) + ': it has no canonical JSON form')
}

export function canonicalize (value) {
  const kind = typeof value
  if (kind === 'number') {
    if (Number.isFinite(value)) return String(value)
    throw new TypeError('jcs: refusing the non-finite number ' + String(value))
  }
  if (kind === 'string') return quote(value)
  if (kind === 'object') return value === null ? 'null' : container(value, new Set())
  if (kind === 'boolean') return value ? 'true' : 'false'
  throw new TypeError('jcs: refusing ' + kindOf(value) + ': it has no canonical JSON form')
}
