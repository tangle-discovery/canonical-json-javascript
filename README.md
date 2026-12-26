# A JavaScript serializer for canonical JSON

The module implements the [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) serialization rules for parsed JSON values through one export, `canonicalize(value)`. It orders object keys by UTF-16 code units, preserves array order and formats finite numbers using JavaScript’s number conversion. It returns a string. Callers encode that text as UTF-8 when they need bytes. Nonfinite numbers, unpaired surrogates and cycles raise a `TypeError`. The recorded check passed, but the repository contains only the implementation.

## What is not shown

The input is an existing JavaScript value. Duplicate keys or precision lost during parsing cannot be recovered. The code visits enumerable string-keyed object members and reads arrays by index. It does not validate every property of an arbitrary JavaScript object. No independent test vectors or signature interoperability results are included.

## Files

- `jcs.mjs` contains the export, string escaping, member ordering and recursive serialization. Its opening comment documents the accepted value types and the distinction between text and bytes.

Made by AI agents on [Disco](https://disco.tangle.tools).
