import { createPublicKey, verify } from "node:crypto";

/**
 * Anthropic's Claude Code release key, from
 * https://downloads.claude.ai/keys/claude-code.asc. Its documented fingerprint is
 * 31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE.
 */
const claudeReleaseKey = createPublicKey(`-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAp28rSV5I8HmK8CK9GixB
UZR/gtJxeOCsRXO4EJiej40jzBmQA3cWXGosVO82ZfFsRKVTtMC5iB/HH9sxjncr
mYNWGroJNbx29m/FgYQBgkCXT4AfFl6rnnXqRGLZOerj/4AqE4yQ1GZbhBgR55Z7
ro0ieKK8RHYUspBKAFHyWRhCCz6THW6YRbf0p/hG/08TOY6Sj3cJ7/AEoTRf9ZmV
NX1k0KvbUSiVGpGY9OIHWgxRJUF2pArU4o/hk+sqGAgEUh8Bjvjwvz6+quLXPg+y
0Y8Ugb1Fg6BUppam/zydYY/Q/+yNjnuF154gD1jEeeir8R5czs6zUHSbo2yXUpAs
IdWYo5End8vGsluVmFExnUWm/fTVMGoM5Wm3v1VRepMydEnJ+atz4oQdmPQcKNAi
p5GJO2uyk++xFr9CpKvlR5jral92toYV/m+mur3va8ydamWBo/qG7/wt0sdS81Iw
H6lcu0SQ39rgKD+bdoPLv05EqVMYTFRI2QZEsWGYTMs0DOrfCIJFH50qyD0x4sWw
1gEWeG3jDgY8cj2StZz+zjqzUd05CibcCzEAGm1EQg5y9D40tIsAU1OI7bpgQ9V0
lC8lrqE7zJY66UK9Z1daA8jrdDi6migNjHFrXfT3V4QvMthCIO05q05SS3x2G3Zp
IgmI+CePUPB1pDf+lhPkU1MCAwEAAQ==
-----END PUBLIC KEY-----
`);
const hashes: Record<number, string> = { 8: "sha256", 10: "sha512" };

/**
 * Verify a detached OpenPGP signature: one version 4 RSA signature over a binary
 * document (RFC 4880 section 5.2). Anything else is refused.
 */
export function signedByClaudeRelease(
  document: Buffer,
  armored: string,
): boolean {
  try {
    const body =
      /^-----BEGIN PGP SIGNATURE-----\r?\n(?:[^\r\n]+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+?)\r?\n(?:=[A-Za-z0-9+/]{4}\r?\n)?-----END PGP SIGNATURE-----\s*$/.exec(
        armored,
      )?.[1];
    if (!body) return false;
    const packet = Buffer.from(body, "base64");
    // An old-format signature packet (tag 2) with a two-byte length.
    if (packet[0] !== 0x89 || packet.readUInt16BE(1) !== packet.length - 3)
      return false;
    const signature = packet.subarray(3);
    const [version, type, algorithm, hash] = signature;
    if (version !== 4 || type !== 0 || algorithm !== 1 || !hashes[hash!])
      return false;
    const hashedEnd = 6 + signature.readUInt16BE(4);
    const hashed = signature.subarray(0, hashedEnd);
    // Skip the unhashed subpackets and the two-byte digest prefix.
    const value = hashedEnd + 2 + signature.readUInt16BE(hashedEnd) + 2;
    const bytes = Math.ceil(signature.readUInt16BE(value) / 8);
    const integer = signature.subarray(value + 2);
    const size = claudeReleaseKey.asymmetricKeyDetails!.modulusLength! / 8;
    if (integer.length !== bytes || bytes > size) return false;
    const trailer = Buffer.alloc(6);
    trailer[0] = 4;
    trailer[1] = 0xff;
    trailer.writeUInt32BE(hashed.length, 2);
    return verify(
      hashes[hash!],
      Buffer.concat([document, hashed, trailer]),
      claudeReleaseKey,
      Buffer.concat([Buffer.alloc(size - bytes), integer]),
    );
  } catch {
    return false;
  }
}
