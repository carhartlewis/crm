import { element, SHA256_ALGORITHM } from "./rfc3161.ts";

/** DER of a granted `TimeStampResp` over `digest`, signed by nobody: for tests. */
export function fakeTimestampResponse(digest: Uint8Array, genTime = "20261204120000Z") {
  const tstInfo = element(
    0x30,
    element(0x02, Uint8Array.of(1)),
    element(0x06, Uint8Array.from([0x2a, 0x03, 0x04])),
    element(0x30, SHA256_ALGORITHM, element(0x04, digest)),
    element(0x02, Uint8Array.of(7)),
    element(0x18, new TextEncoder().encode(genTime)),
  );

  const signedData = element(
    0x30,
    element(0x02, Uint8Array.of(3)),
    element(0x31, SHA256_ALGORITHM),
    element(
      0x30,
      element(
        0x06,
        Uint8Array.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x10, 0x01, 0x04]),
      ),
      element(0xa0, element(0x04, tstInfo)),
    ),
    element(0x31),
  );

  const token = element(
    0x30,
    element(0x06, Uint8Array.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02])),
    element(0xa0, signedData),
  );

  return element(0x30, element(0x30, element(0x02, Uint8Array.of(0))), token);
}

/** DER of a refused `TimeStampResp` (status 2, rejection). */
export function refusedTimestampResponse() {
  return element(0x30, element(0x30, element(0x02, Uint8Array.of(2))));
}
